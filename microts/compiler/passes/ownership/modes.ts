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
import type { CapUse, MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { mapOperands, rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import type { Storage } from "./alias.ts";
import { type Body, isDowncast, localPlace, type OwnershipContext } from "./context.ts";
import { insertBefore, letValue, pinned, statements } from "./edit.ts";
import type { Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import { Reasons } from "./reasons.ts";
import { mapUses, type Use, usesOf } from "./uses.ts";

type Decision =
  | { readonly kind: "operand"; readonly operand: Operand }
  /** The value of the operand, as an rvalue of its own. */
  | { readonly kind: "value"; readonly value: Rvalue };

export function chooseModes(cx: OwnershipContext, body: Body, flows: Flows): void {
  const { fn, block } = body;
  const chooser = new Chooser(cx, flows.now);
  // The decisions follow from the body as a whole, so all of them come before the first change.
  const decisions = new Map<MirStmt, ReadonlyMap<number, Decision>>();
  const selectors = new Map<MirStmt, ReadonlySet<MirLocalId>>();
  for (const stmt of statements(block)) {
    const uses = usesOf(cx, fn, stmt);
    const beside = chooser.beside(stmt, uses);
    decisions.set(stmt, new Map(uses.map((use) => [use.index, chooser.decide(stmt, use, beside)])));
    if (stmt.kind === "assign") selectors.set(stmt, chooser.writtenSelectors(stmt.place, beside));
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
  flows.changed();
}

function isTake(stmt: MirStmt): boolean {
  return rvalueOf(stmt)?.kind === "take";
}

/** What a statement does besides the use of one operand. */
interface Beside {
  /** An operand takes a value out of its place, or needs a copy of it. */
  readonly consumes: boolean;
  /** The operands that are lent for writing. */
  readonly lent: readonly Place[];
  /** Those, and the place the value itself stores to. */
  readonly written: readonly Storage[];
  readonly handed: readonly CapUse[];
}

class Chooser {
  private readonly reasons: Reasons;

  constructor(
    private readonly cx: OwnershipContext,
    private readonly flow: Flow,
  ) {
    this.reasons = new Reasons(flow);
  }

  beside(stmt: MirStmt, uses: readonly Use[]): Beside {
    const value = rvalueOf(stmt);
    const lent = uses.flatMap(({ operand, role }) => (role === "mut" && operand.kind !== "const" ? [operand.place] : []));
    const written = [...lent, ...(value === null ? [] : writtenByValue(value))].map((place) => this.flow.aliases.resolve(place));
    return { consumes: uses.some(({ role, operand }) => role === "consume" && operand.kind !== "const"), lent, written, handed: handedCaps(this.cx.program, stmt) };
  }

  decide(stmt: MirStmt, { operand, role, index }: Use, beside: Beside): Decision {
    if (operand.kind === "const") return { kind: "operand", operand };
    const { place } = operand;
    switch (role) {
      case "copy": {
        const copied = op.copy(place);
        const isHeld = this.isShutOut(stmt, place, beside) || (beside.consumes && this.leavesBefore(stmt, place, index));
        return isHeld ? { kind: "value", value: rv.use(copied) } : { kind: "operand", operand: copied };
      }
      case "inspect":
        return { kind: "operand", operand: op.borrow(place) };
      case "mut":
        return { kind: "operand", operand: op.borrowMut(place) };
      case "consume": {
        const given = this.flow.give(place, { kind: "after", stmt }, { index });
        if (given === null) return { kind: "value", value: rv.clone(op.borrow(place), this.reasons.of(stmt, place, beside.lent)) };
        return given.how === "move" ? { kind: "operand", operand: op.move(given.place) } : { kind: "value", value: rv.take(given.place) };
      }
      default:
        return unreachable(role, "role");
    }
  }

  /** An exclusive reference of the statement is in use when the operand is read. */
  private isShutOut(stmt: MirStmt, place: Place, { consumes, written, handed }: Beside): boolean {
    const { aliases } = this.flow;
    const read = aliases.at(place, stmt);
    const isExclusive = read.some(({ via }) => via.some((local) => this.flow.body.fn.locals.get(local).binding === "mut"));
    if (handed.some(({ cap, mode }) => (mode === "exclusive" || isExclusive) && read.some(({ place: { base } }) => base.kind === "cap" && base.cap === cap))) return true;
    // A value that leaves its place ends the references to what is around it.
    if (read.some(({ via }) => via.length > 0) && consumes) return true;
    if (written.length === 0) return false;
    const selecting = indexLocals(place).map((local) => aliases.resolve(localPlace(this.flow.body.fn, local)));
    return written.some((other) => [...read, ...selecting].some((each) => this.flow.clash(other, each)));
  }

  /**
   * Another operand takes the value the copy is a part of. The copy is read before the
   * statement where the value leaves first: by an operand that is evaluated earlier, or by
   * one that gets its value before the statement. It is also read before the statement where
   * it is inside a payload: payload.ts binds the payload to a reference, and a value does not
   * move in a statement that uses a reference into it.
   */
  private leavesBefore(stmt: MirStmt, place: Place, index: number): boolean {
    const { flow } = this;
    return flow.aliases.at(place, stmt).some((copied) => flow.accessesNear(stmt, copied).some(({ use }) => {
      if (use?.role !== "consume" || use.operand.kind === "const" || !flow.overlap(flow.aliases.resolve(use.operand.place), copied)) return false;
      const given = flow.give(use.operand.place, { kind: "after", stmt }, { index: use.index });
      return given !== null && (given.how === "take" || use.index < index || place.proj.some(isDowncast));
    }));
  }

  /** Rust evaluates the value of an assignment first. These locals select the target by what they hold before it. */
  writtenSelectors(target: Place, { written }: Beside): ReadonlySet<MirLocalId> {
    const { aliases, body } = this.flow;
    return new Set(indexLocals(target).filter((local) => written.some((other) => this.flow.clash(other, aliases.resolve(localPlace(body.fn, local))))));
  }
}

/** The place the value itself stores to. */
function writtenByValue(value: Rvalue): readonly Place[] {
  return value.kind === "replace" || value.kind === "take" ? [value.place] : [];
}
