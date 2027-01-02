/**
 * Arguments for writing that the caller does not need back.
 *
 *   fn push(acc: &mut [i32]) -> [i32]          fn push.given(acc: [i32]) -> [i32]
 *     … return clone(&acc)                       … return move acc
 *   acc = push(&mut acc)                       acc = push.given(move acc)
 *
 * A function that changes the object it is lent and then keeps it, returns it or stores a
 * part of it has to copy what it keeps: the caller still has the object. Where the value can
 * leave the place the caller lends, the function receives it instead, and what it keeps
 * moves. That changes nothing the program can see. What the function writes through the
 * parameter reaches the same object, which has one owner at every moment; the caller reads
 * nothing of the place before it stores to it again, and neither does the function or one it
 * calls, by another name: this is what `Flow.give` answers.
 *
 * The calls where the value has to stay keep the function as it is.
 */

import type { FnId, MirLocalId } from "../../support/ids.ts";
import { rv } from "../../mir/construct.ts";
import type { MirStmt, Operand } from "../../mir/nodes.ts";
import { rvalueOf } from "../../mir/visit.ts";
import { Aliases } from "./alias.ts";
import { readAhead } from "./ahead.ts";
import { type Body, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import { statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import type { Flow } from "./flow.ts";
import { Flows } from "./flows.ts";
import { normalise } from "./normalise.ts";
import { takeOwnership } from "./own.ts";
import { savedParts } from "./parts.ts";
import type { Specialiser } from "./specialise.ts";
import { usesOf } from "./uses.ts";

interface Given {
  readonly callee: FnId;
  /** The positions of the parameters the function receives by value, in ascending order. */
  readonly params: readonly number[];
  readonly fn: FnId;
}

export class Giver {
  private readonly made: Given[] = [];
  /** By function and position: having the value saves the function a copy. */
  private readonly saving = new Map<FnId, Map<number, boolean>>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly effects: CallEffects,
    private readonly specialiser: Specialiser,
  ) {}

  /** Gives every argument for writing away that can leave its place and that the function keeps something of. */
  giveArguments({ fn, block }: Body, flows: Flows): void {
    const flow = flows.now;
    let changed = false;
    // A place that one call empties is read by no other one before it has a value again, so the answers hold together.
    for (const stmt of statements(block)) {
      const value = rvalueOf(stmt);
      if (value?.kind !== "call" || (stmt.kind !== "let" && stmt.kind !== "assign" && stmt.kind !== "eval")) continue;
      const params = usesOf(this.cx, fn, stmt).flatMap(({ operand, role, index }) => {
        return role === "mut" && this.canGive(flow, stmt, operand, index) && this.saves(value.fn, index) ? [index] : [];
      });
      if (params.length === 0) continue;
      stmt.value = rv.call(this.request(value.fn, params, fn.id), value.args);
      changed = true;
    }
    if (changed) flows.changed();
  }

  /** The value of the operand can leave its place for the call. A bitwise copy has nothing to save. */
  private canGive(flow: Flow, stmt: MirStmt, operand: Operand, index: number): boolean {
    return operand.kind !== "const" && !this.cx.copyable(operand.place.ty) && flow.give(operand.place, { kind: "after", stmt }, { index }) !== null;
  }

  private request(callee: FnId, params: readonly number[], from: FnId): FnId {
    const known = this.made.find((other) => other.callee === callee && other.params.length === params.length && other.params.every((param, i) => param === params[i]));
    if (known !== undefined) return known.fn;
    const fn = this.specialiser.copy(callee, "given", from);
    this.made.push({ callee, params, fn: fn.id });
    this.specialiser.finish([{ fn, callee, given: new Set(params.flatMap((param) => fn.params[param] ?? [])) }]);
    return fn.id;
  }

  /**
   * The function takes the parameter, or a part of it, without a copy when it has the value.
   * A function that hands the parameter on for writing does when its callee does. Functions
   * that call each other save a copy only where one of them does by itself: an answer that
   * was asked for while the same question was open is not kept, unless it is yes.
   */
  private saves(callee: FnId, param: number, open: readonly Given[] = []): boolean {
    const known = this.saving.get(callee)?.get(param);
    if (known !== undefined) return known;
    if (open.some((other) => other.fn === callee && other.params[0] === param)) return false;
    const found = this.trial(callee, param, [...open, { callee, params: [param], fn: callee }]);
    if (found || open.length === 0) {
      const answers = this.saving.get(callee);
      if (answers === undefined) this.saving.set(callee, new Map([[param, found]]));
      else answers.set(param, found);
    }
    return found;
  }

  private trial(callee: FnId, param: number, open: readonly Given[]): boolean {
    const { cx } = this;
    const body = this.specialiser.original(callee);
    const local = body?.fn.params[param];
    if (body === null || local === undefined || !this.mayKeep(body, local)) return false;
    const { params, locals } = cx.program.fns.get(callee);
    setBinding(body.fn, local, "value");
    normalise(cx, body, this.effects);
    for (const other of params) if (other !== local) setBinding(body.fn, other, locals.get(other).binding);
    const flows = new Flows(cx, body, this.effects);
    takeOwnership(cx, body, flows);
    readAhead(cx, body, flows);
    return savedParts(cx, body, flows.now).has(local) || this.givesOn(body, flows.now, local, open);
  }

  /** The body uses the parameter or a part of it as a value of its own, or lends it on for writing. */
  private mayKeep({ fn, block }: Body, local: MirLocalId): boolean {
    const aliases = new Aliases(this.cx, { fn, block });
    return statements(block).some((stmt) => {
      this.cx.work.count(1);
      const isCall = rvalueOf(stmt)?.kind === "call";
      return usesOf(this.cx, fn, stmt).some(({ operand, role }) => operand.kind !== "const" && (role === "consume" || (isCall && role === "mut")) && rootLocal(aliases.resolve(operand.place).place) === local);
    });
  }

  private givesOn({ fn, block }: Body, flow: Flow, local: MirLocalId, open: readonly Given[]): boolean {
    return statements(block).some((stmt) => {
      const value = rvalueOf(stmt);
      if (value?.kind !== "call") return false;
      return usesOf(this.cx, fn, stmt).some(({ operand, role, index }) => {
        if (role !== "mut" || operand.kind === "const" || rootLocal(flow.aliases.resolve(operand.place).place) !== local) return false;
        return this.canGive(flow, stmt, operand, index) && this.saves(value.fn, index, open);
      });
    });
  }
}
