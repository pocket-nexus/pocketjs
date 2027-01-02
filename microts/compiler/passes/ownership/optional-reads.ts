/**
 * A reference to an option as an option of a reference.
 *
 *   fn sizeOf(s: &Style?null) { match s { … } }      fn sizeOf(s: &?Style?null) { match s { … } }
 *   let c = clone(&style)                            call sizeOf(&style)
 *   let o = make some { move c }
 *   call sizeOf(&o)
 *
 * The callee looks at the payload alone: it matches or unwraps the parameter into references
 * and bitwise copies, or lends it on to a function that does the same. A caller with a place for
 * the payload then lends it, and one with a stored option lends the payload of that.
 *
 * No read can see a difference. The copy has the value its source has when it is made. The
 * statements from there to the call write nothing, and the call is refused when it can write
 * the source: by its own capabilities, or through another argument. So the callee finds in the
 * place what the copy would have held.
 */

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId } from "../../support/ids.ts";
import { op } from "../../mir/construct.ts";
import type { MirBlock, MirStmt, Operand, Place } from "../../mir/nodes.ts";
import { placesOverlap } from "../../mir/place.ts";
import { forEachNestedBlock, forEachPlace, forEachStmt, rvalueOf } from "../../mir/visit.ts";
import { Aliases } from "./alias.ts";
import { type Body, type OwnershipContext, rootLocal } from "./context.ts";
import { Edits, type Let } from "./edit.ts";
import { argsOf, type Calls, setArgs } from "./optional.ts";

interface Reader {
  readonly body: Body;
  readonly index: number;
  readonly param: MirLocalId;
}

export function lendOptional(cx: OwnershipContext, calls: Calls): void {
  const readers = calls.free.flatMap((body) =>
    body.fn.params.flatMap((param, index): readonly Reader[] => {
      const { binding, ty, optional } = body.fn.locals.get(param);
      const isReturned = body.fn.retRef?.kind === "param" && body.fn.retRef.local === param;
      return binding === "ref" && optional !== true && cx.types.get(ty).kind === "option" && !isReturned ? [{ body, index, param }] : [];
    }),
  );
  const handedTo = new Map(readers.map((reader) => [reader, readersAfter(cx, reader, readers)]));
  // A reader that hands the option to a function that is none is none itself.
  for (let size = -1; size !== handedTo.size; ) {
    size = handedTo.size;
    for (const [reader, others] of handedTo) if (others === null || others.some((other) => !handedTo.has(other))) handedTo.delete(reader);
  }
  const chosen = new Set<Reader>();
  const callers = new Map<FnId, Caller>();
  for (const reader of handedTo.keys()) {
    for (const site of calls.of(reader.body.fn.id)) {
      const caller = callers.get(site.body.fn.id) ?? new Caller(cx, site.body);
      callers.set(site.body.fn.id, caller);
      if (caller.lend(site.stmt, reader.index)) chosen.add(reader);
    }
  }
  for (const caller of callers.values()) caller.finish();
  // The iteration reaches the readers that are added while it runs.
  for (const reader of chosen) {
    reader.body.fn.locals.get(reader.param).optional = true;
    for (const other of handedTo.get(reader) ?? []) chosen.add(other);
  }
}

/** The readers the parameter is handed to. Null when it has a use that needs the option as a whole. */
function readersAfter(cx: OwnershipContext, { body: { fn, block }, param }: Reader, readers: readonly Reader[]): readonly Reader[] | null {
  const found: Reader[] = [];
  let isFit = true;
  forEachStmt(block, (stmt) => {
    cx.work.count(1);
    const known = new Set<Place>();
    // Nothing moves out of a reference, so what these bind is a reference or a bitwise copy.
    if (stmt.kind === "match") known.add(stmt.scrutinee);
    if (stmt.kind === "unwrap") known.add(stmt.place);
    const value = rvalueOf(stmt);
    if (value?.kind === "call") {
      value.args.forEach((arg, index) => {
        const next = readers.find((reader) => reader.body.fn.id === value.fn && reader.index === index);
        if (arg.kind === "const" || next === undefined) return;
        known.add(arg.place);
        if (rootLocal(arg.place) === param && arg.place.proj.length === 0) found.push(next);
      });
    }
    forEachPlace(stmt, fn, (place) => void (rootLocal(place) === param && (place.proj.length > 0 || !known.has(place)) && (isFit = false)));
  });
  return isFit ? found : null;
}

/** A function with calls that get an option which was made around a copy. */
class Caller {
  private readonly aliases: Aliases;
  private readonly uses = new Map<MirLocalId, number>();
  private readonly declared = new Map<MirLocalId, Let>();
  /** Where each statement is. The edits are made at the end, so it stays there. */
  private readonly at = new Map<MirStmt, { readonly stmts: readonly MirStmt[]; readonly index: number }>();
  private readonly edits = new Edits();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly body: Body,
  ) {
    this.aliases = new Aliases(cx, body);
    const number = ({ stmts }: MirBlock): void => stmts.forEach((stmt, index) => void this.at.set(stmt, { stmts, index }));
    number(body.block);
    forEachStmt(body.block, (stmt) => {
      cx.work.count(1);
      if (stmt.kind === "let") this.declared.set(stmt.local, stmt);
      forEachNestedBlock(stmt, number);
      forEachPlace(stmt, body.fn, (place) => {
        const root = rootLocal(place);
        if (root !== null) this.uses.set(root, (this.uses.get(root) ?? 0) + 1);
      });
    });
  }

  finish(): void {
    this.edits.apply(this.body.block);
  }

  /** Lends the source of the copy to the call, where no read can see the difference. */
  lend(stmt: MirStmt, index: number): boolean {
    const args = argsOf(stmt);
    const made = this.onlyFor(args[index]);
    if (made?.value?.kind !== "aggregate" || made.value.how.kind !== "some") return false;
    const copied = this.onlyFor(made.value.fields[0]?.value);
    if (copied?.value?.kind !== "clone" || copied.value.value.kind === "const") return false;
    const between = this.between(copied, stmt);
    if (between === null || !between.includes(made)) return false;
    const { place } = copied.value.value;
    const places = this.aliases.all(place).map((storage) => storage.place);
    if (!between.every((each) => isQuiet(each) && !this.takesFrom(each, places)) || this.reaches(stmt, places)) return false;
    setArgs(stmt, args.with(index, op.borrow(place)));
    for (const each of [made, copied]) this.edits.replace(each, []);
    return true;
  }

  /** The declaration of the local that the operand names, when nothing else uses the local. */
  private onlyFor(operand: Operand | undefined): Let | undefined {
    if (operand === undefined || operand.kind === "const" || operand.place.proj.length > 0) return undefined;
    const local = rootLocal(operand.place);
    return local === null || this.uses.get(local) !== 1 ? undefined : this.declared.get(local);
  }

  /** The statements between two of one block. */
  private between(first: MirStmt, last: MirStmt): readonly MirStmt[] | null {
    const from = this.at.get(first);
    const to = this.at.get(last);
    return from === undefined || to === undefined || from.stmts !== to.stmts ? null : from.stmts.slice(from.index + 1, to.index);
  }

  /** A value moves out of one of the places, or a place is lent for writing. */
  private takesFrom(stmt: MirStmt, places: readonly Place[]): boolean {
    let found = false;
    forEachPlace(stmt, this.body.fn, (place, access) => {
      if (access !== "move" && access !== "borrowMut") return;
      found ||= this.aliases.all(place).some((storage) => places.some((other) => placesOverlap(storage.place, other)));
    });
    return found;
  }

  /** The call can write one of the places, or has to have it for itself. */
  private reaches(stmt: MirStmt, places: readonly Place[]): boolean {
    const value = rvalueOf(stmt);
    const exclusive = value?.kind === "call" ? this.cx.program.fns.get(value.fn).caps.filter(({ mode }) => mode === "exclusive") : [];
    return this.takesFrom(stmt, places) || places.some(({ base }) => base.kind === "cap" && exclusive.some(({ cap }) => cap === base.cap));
  }
}

/** The statement makes a value or a shared reference, and runs no other function. */
function isQuiet(stmt: MirStmt): boolean {
  if (stmt.kind !== "let" || stmt.value === null) return false;
  switch (stmt.value.kind) {
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "clone":
      return true;
    case "ref":
      return !stmt.value.mutable;
    case "call":
    case "rt":
    case "await":
    case "take":
    case "replace":
      return false;
    default:
      return unreachable(stmt.value, "rvalue");
  }
}
