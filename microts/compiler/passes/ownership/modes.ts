/**
 * Gives every operand its mode. A value leaves its place at the last use, by a move out
 * of a local or by `take` out of storage that stays. Where it cannot leave, it is copied,
 * and the copy says why. What an exclusive reference of the same statement would keep
 * from being read is read into a local before the statement.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { indexLocals } from "../../mir/dataflow-places.ts";
import type { CloneReason, MirBlock, MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { forEachDeclaredLocal, forEachNestedBlock, mapOperands, rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import type { Storage } from "./alias.ts";
import { type Body, localPlace, type OwnershipContext } from "./context.ts";
import { insertBefore, letValue, pinned, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { mapUses, type Use, usesOf } from "./uses.ts";

type Decision =
  | { readonly kind: "operand"; readonly operand: Operand }
  /** The value of the operand, as an rvalue of its own. */
  | { readonly kind: "value"; readonly value: Rvalue };

export function chooseModes(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  const { fn, block } = body;
  const chooser = new Chooser(cx, new Flow(cx, body, effects));
  // The decisions follow from the body as a whole, so all of them come before the first change.
  const decisions = new Map<MirStmt, ReadonlyMap<number, Decision>>();
  const selectors = new Map<MirStmt, ReadonlySet<MirLocalId>>();
  for (const stmt of statements(block)) {
    const uses = usesOf(cx, fn, stmt);
    decisions.set(stmt, new Map(uses.map((use) => [use.index, chooser.decide(stmt, use, uses)])));
    if (stmt.kind === "assign") selectors.set(stmt, chooser.writtenSelectors(stmt.place, stmt.value, uses));
  }
  insertBefore(block, (stmt) => {
    const chosen = decisions.get(stmt);
    if (chosen === undefined) return [];
    const before: MirStmt[] = [];
    const whole = rvalueOf(stmt)?.kind === "use" ? chosen.get(0) : undefined;
    if (whole?.kind === "value") {
      if (stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval") stmt.value = whole.value;
    } else {
      mapUses(cx, fn, stmt, ({ operand, index }) => {
        const decision = chosen.get(index);
        if (decision === undefined) return operand;
        if (decision.kind === "operand") return decision.operand;
        const held = letValue(fn, "value", operand.kind === "const" ? operand.ty : operand.place.ty, decision.value, stmt.span);
        before.push(held);
        const place = localPlace(fn, held.local);
        return cx.copyable(place.ty) ? op.copy(place) : op.move(place);
      });
    }
    const written = selectors.get(stmt);
    if (stmt.kind === "assign" && written !== undefined) {
      const { before: held, place } = pinned(fn, stmt.place, (local) => written.has(local), stmt.span);
      stmt.place = place;
      before.unshift(...held);
    }
    // What only reads comes before what leaves a place empty.
    before.sort((a, b) => Number(isTake(a)) - Number(isTake(b)));
    for (const each of [...before, stmt]) mapOperands(each, (operand) => (operand.kind === "read" ? op.copy(operand.place) : operand));
    return before;
  });
}

function isTake(stmt: MirStmt): boolean {
  return rvalueOf(stmt)?.kind === "take";
}

class Chooser {
  private readonly loops: LoopNesting;

  constructor(
    private readonly cx: OwnershipContext,
    private readonly flow: Flow,
  ) {
    this.loops = new LoopNesting(flow.body);
  }

  decide(stmt: MirStmt, { operand, role }: Use, uses: readonly Use[]): Decision {
    if (operand.kind === "const") return { kind: "operand", operand };
    const { place } = operand;
    switch (role) {
      case "copy": {
        const copied = op.copy(place);
        return this.isShutOut(stmt, place, uses) ? { kind: "value", value: rv.use(copied) } : { kind: "operand", operand: copied };
      }
      case "inspect":
        return { kind: "operand", operand: op.borrow(place) };
      case "mut":
        return { kind: "operand", operand: op.borrowMut(place) };
      case "consume": {
        const given = this.flow.give(place, { kind: "after", stmt });
        if (given === null) return { kind: "value", value: rv.clone(op.borrow(place), this.reason(stmt, place, uses)) };
        return given.how === "move" ? { kind: "operand", operand: op.move(given.place) } : { kind: "value", value: rv.take(given.place) };
      }
      default:
        return unreachable(role, "role");
    }
  }

  /** An exclusive reference of the statement is in use when the operand is read. */
  private isShutOut(stmt: MirStmt, place: Place, uses: readonly Use[]): boolean {
    const { aliases } = this.flow;
    const read = aliases.resolve(place);
    const { base } = read.place;
    const isExclusive = read.via.some((local) => this.flow.body.fn.locals.get(local).binding === "mut");
    if (handedCaps(this.cx.program, stmt).some(({ cap, mode }) => (mode === "exclusive" || isExclusive) && base.kind === "cap" && base.cap === cap)) return true;
    // A value that leaves its place ends the references to what is around it.
    if (read.via.length > 0 && uses.some(({ role, operand }) => role === "consume" && operand.kind !== "const")) return true;
    const value = rvalueOf(stmt);
    const written = [...writtenOperands(uses), ...(value === null ? [] : writtenByValue(value))];
    const selecting = indexLocals(place).map((local) => aliases.resolve(localPlace(this.flow.body.fn, local)));
    return written.some((other) => [read, ...selecting].some((each) => this.flow.clash(aliases.resolve(other), each)));
  }

  /** Rust evaluates the value of an assignment first. These locals select the target by what they hold before it. */
  writtenSelectors(target: Place, value: Rvalue, uses: readonly Use[]): ReadonlySet<MirLocalId> {
    const { aliases, body } = this.flow;
    const written = [...writtenOperands(uses), ...writtenByValue(value)].map((place) => aliases.resolve(place));
    return new Set(indexLocals(target).filter((local) => written.some((other) => this.flow.clash(other, aliases.resolve(localPlace(body.fn, local))))));
  }

  private reason(stmt: MirStmt, place: Place, uses: readonly Use[]): CloneReason {
    const { flow } = this;
    const source = flow.aliases.resolve(place);
    if (writtenOperands(uses).some((other) => flow.overlap(flow.aliases.resolve(other), source))) return "call-overlap";
    if (source.via.some((local) => this.loops.isItem(local))) return "collect-from-borrow";
    if (stmt.kind === "let" && stmt.value?.kind === "use" && source.place.base.kind === "cap" && !flow.keeps(source, stmt.local)) return "cell-snapshot";
    if (!this.isOwn(source)) return "borrowed-source";
    const { base } = source.place;
    if (base.kind === "local" && this.loops.isOutside(stmt, base.local)) return "loop-carried";
    return "live-after-consume";
  }

  /** The value is in a local, where nothing but a later use keeps it from leaving. */
  private isOwn({ place: { base, proj } }: Storage): boolean {
    return base.kind === "local" && this.flow.body.fn.locals.get(base.local).binding === "value" && !proj.some(({ kind }) => kind === "index");
  }
}

/** The place the value itself stores to. */
function writtenByValue(value: Rvalue): readonly Place[] {
  return value.kind === "replace" || value.kind === "take" ? [value.place] : [];
}

function writtenOperands(uses: readonly Use[]): readonly Place[] {
  return uses.flatMap(({ operand, role }) => (role === "mut" && operand.kind !== "const" ? [operand.place] : []));
}

/** The loops around each statement and each declaration. */
class LoopNesting {
  private readonly around = new Map<MirStmt, readonly MirStmt[]>();
  private readonly declared = new Map<MirLocalId, readonly MirStmt[]>();
  private readonly items = new Set<MirLocalId>();

  constructor({ block }: Body) {
    this.visit(block, []);
  }

  isItem(local: MirLocalId): boolean {
    return this.items.has(local);
  }

  /** A loop around the statement runs several times for one value of the local. */
  isOutside(stmt: MirStmt, local: MirLocalId): boolean {
    const declared = this.declared.get(local) ?? [];
    return (this.around.get(stmt) ?? []).some((loop) => !declared.includes(loop));
  }

  private visit(block: MirBlock, loops: readonly MirStmt[]): void {
    for (const stmt of block.stmts) {
      this.around.set(stmt, loops);
      if (stmt.kind === "forEach") this.items.add(stmt.item);
      const inside = stmt.kind === "loop" || stmt.kind === "forRange" || stmt.kind === "forEach" || stmt.kind === "sortBy" ? [...loops, stmt] : loops;
      forEachDeclaredLocal(stmt, (local) => void this.declared.set(local, inside));
      forEachNestedBlock(stmt, (nested) => this.visit(nested, inside));
    }
  }
}
