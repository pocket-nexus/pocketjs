// What a statement does to storage, before and after the operands have a mode.

import { unreachable } from "../../support/assert.ts";
import type { CapId, FnId, MirLocalId } from "../../support/ids.ts";
import type { StorageAccess, StorageModel } from "../../mir/dataflow-live.ts";
import type { CapUse, MatchBind, MirProgram, MirStmt, Place, RtStatic, Rvalue } from "../../mir/nodes.ts";
import { noteLeft } from "../../mir/notes.ts";
import { rtOpInfo } from "../../mir/rtops.ts";
import { forEachOperandInPlace, lateBindingOf, rvalueOf } from "../../mir/visit.ts";
import type { Aliases, Storage } from "./alias.ts";
import type { Body, OwnershipContext } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import { type Use, usesOf } from "./uses.ts";

export interface Access {
  readonly storage: Storage;
  /** An "update" may read what it replaces. */
  readonly effect: "read" | "length" | "write" | "update";
  /** The access needs the place for itself: a write, a move, an exclusive reference. */
  readonly exclusive: boolean;
  /** A reference to the place is in use while the call or the operation runs. */
  readonly held: boolean;
  /** The reference locals the access makes. Making one reads and writes nothing. */
  readonly creates: readonly MirLocalId[];
  /** The parameter of the callee that names the place during the call. */
  readonly lentTo: { readonly callee: FnId; readonly param: number } | null;
  /** The operand the access comes from. Null for a place the statement has besides its operands. */
  readonly use: Use | null;
}

/** The accesses of the own part of a statement in the order of evaluation. What a callee does to its capabilities is not among them. */
export function accessesOf(cx: OwnershipContext, body: Body, aliases: Aliases, stmt: MirStmt): readonly Access[] {
  const { fn } = body;
  const found: Access[] = [];
  const add = (place: Place, rest: Plain & Partial<Pick<Access, "creates" | "lentTo" | "use">>) => {
    for (const storage of aliases.at(place, stmt)) found.push({ storage, creates: [], lentTo: null, use: null, ...rest });
  };
  const atoms = (place: Place) =>
    forEachOperandInPlace(place, (operand) => {
      if (operand.kind !== "const") add(operand.place, READ);
    });

  const value = rvalueOf(stmt);
  const called = value?.kind === "call" || value?.kind === "rt";
  const isLength = value?.kind === "rt" && (value.op === "seq.length" || value.op === "seq.capacity");
  const made = stmt.kind === "let" ? stmt.local : lateBindingOf(stmt)?.local;
  if (stmt.kind === "assign") atoms(stmt.place);
  for (const use of usesOf(cx, fn, stmt)) {
    if (use.operand.kind === "const") continue;
    const { place } = use.operand;
    atoms(place);
    const lends = use.role === "inspect" || use.role === "mut";
    const exclusive = isExclusive(use);
    if (stmt.kind === "forEach" && lends) {
      const creates = fn.locals.get(stmt.item).binding === "value" ? [] : [stmt.item];
      add(place, { effect: "read", exclusive, held: false, creates, use });
    } else add(place, { effect: isLength ? "length" : use.role === "mut" ? "update" : "read", exclusive, held: called && lends, lentTo: value?.kind === "call" && lends ? { callee: value.fn, param: use.index } : null, use });
  }

  const bound = (place: Place, binds: readonly MatchBind[]) => {
    const references = binds.filter(({ local }) => fn.locals.get(local).binding !== "value").map(({ local }) => local);
    const exclusive = binds.some(({ local }) => {
      const { binding, ty } = fn.locals.get(local);
      return binding === "mut" || (binding === "value" && !cx.copyable(ty));
    });
    add(place, { effect: "read", exclusive, held: false, creates: references });
  };
  switch (stmt.kind) {
    case "match":
      atoms(stmt.scrutinee);
      bound(stmt.scrutinee, stmt.arms.flatMap((arm) => arm.binds));
      break;
    case "unwrap":
      atoms(stmt.place);
      bound(stmt.place, stmt.binds);
      break;
    case "sortBy":
      atoms(stmt.target);
      add(stmt.target, UPDATE);
      break;
    case "let":
    case "assign":
    case "eval":
      if (value !== null) placeOf(value, (place, access) => {
        atoms(place);
        add(place, access === UPDATE ? access : { ...access, creates: made === undefined ? [] : [made] });
      });
      // A reference local that is bound stores nothing.
      if (stmt.kind === "assign" && made === undefined) add(stmt.place, WRITE);
      break;
    case "if":
    case "loop":
    case "forRange":
    case "forEach":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
      break;
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
  return found;
}

type Plain = Omit<Access, "storage" | "creates" | "lentTo" | "use">;
const READ: Plain = { effect: "read", exclusive: false, held: false };
const WRITE: Plain = { effect: "write", exclusive: true, held: false };
const UPDATE: Plain = { effect: "update", exclusive: true, held: false };

/** The place an rvalue has besides its operands. */
function placeOf(value: Rvalue, visit: (place: Place, access: Plain) => void): void {
  switch (value.kind) {
    case "ref":
      return visit(value.place, { ...READ, exclusive: value.mutable });
    case "take":
    case "replace":
      return visit(value.place, UPDATE);
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "call":
    case "rt":
    case "await":
    case "clone":
      return;
    default:
      return unreachable(value, "rvalue");
  }
}

function isExclusive({ operand, role }: Use): boolean {
  switch (operand.kind) {
    case "move":
    case "borrowMut":
      return true;
    case "const":
    case "copy":
    case "borrow":
      return false;
    case "read":
      return role === "mut";
    default:
      return unreachable(operand, "operand");
  }
}

/** The capabilities a statement hands on as a whole: those of a callee and those of a runtime operation. */
export function handedCaps(program: MirProgram, stmt: MirStmt): readonly CapUse[] {
  const value = rvalueOf(stmt);
  if (value?.kind === "call") return program.fns.get(value.fn).caps;
  if (value?.kind !== "rt") return [];
  return rtOpInfo(value.op).caps.flatMap(({ cap, mode }) => {
    const id = cap === "unit" ? unitCap(program, value.statics) : null;
    return id === null ? [] : [{ cap: id, mode }];
  });
}

/** See `RtOpInfo.caps`. The capabilities of the services hold no place. */
function unitCap({ units, cells }: MirProgram, statics: readonly RtStatic[]): CapId | null {
  for (const arg of statics) {
    if (arg.kind === "unit") return units.get(arg.unit).cap;
    if (arg.kind === "cell") return units.get(cells.get(arg.cell).unit).cap;
  }
  return null;
}

export function calleeOf(stmt: MirStmt): FnId | null {
  const value = rvalueOf(stmt);
  return value?.kind === "call" ? value.fn : null;
}

/**
 * The storage behind every place a function reads and writes, with what its callees do to
 * the application state. `accesses` are those of `accessesOf`.
 */
export function storageModel({ fn }: Body, effects: CallEffects, accesses: (stmt: MirStmt) => readonly Access[]): StorageModel {
  const known = new Map<MirStmt, readonly StorageAccess[]>();
  const collect = (stmt: MirStmt): readonly StorageAccess[] => {
    const callee = calleeOf(stmt);
    const called = callee === null ? [] : effects.of(callee).reads.map((place): StorageAccess => ({ place, effect: "read" }));
    const own = accesses(stmt).map(({ storage, effect }): StorageAccess => ({ place: storage.place, effect: effect === "update" ? "read" : effect, via: storage.via }));
    // The store of an assignment comes after the call that gives the value.
    return [...own.filter(({ effect }) => effect !== "write"), ...called, ...own.filter(({ effect }) => effect === "write")];
  };
  const named = new Set(fn.params.filter((param) => fn.locals.get(param).binding !== "value"));
  return {
    accesses: (stmt) => {
      let found = known.get(stmt);
      if (found === undefined) known.set(stmt, (found = collect(stmt)));
      return found;
    },
    outlives: ({ base }) => base.kind !== "local" || named.has(base.local),
  };
}
