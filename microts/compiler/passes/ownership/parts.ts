/**
 * Parameters that are lent although the body takes parts of them: a field for an object it
 * returns, the elements of an array it loops over. Each part costs a copy. Where every
 * caller can give the argument away, the parameter is passed by value and the parts leave it.
 *
 * Whether an argument can leave its place depends on the references around the call, which
 * own.ts turns into values first, and on the reads ahead.ts moves. So the answers come from a trial of these steps on a copy of
 * the body, with the parameters in question by value.
 */

import { type FnId, IndexVec, type MirLocalId } from "../../support/ids.ts";
import type { MirFn, MirLocal, Place } from "../../mir/nodes.ts";
import { bindsOf, calledFns, forEachStmt, rvalueOf } from "../../mir/visit.ts";
import { readAhead } from "./ahead.ts";
import { Aliases } from "./alias.ts";
import { type Body, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import type { Flow } from "./flow.ts";
import { Flows } from "./flows.ts";
import { takeOwnership } from "./own.ts";
import type { Lent } from "./params.ts";
import { usesOf } from "./uses.ts";

export function giveParts(cx: OwnershipContext, effects: CallEffects, bodies: readonly Body[], lent: Lent, callers: (fn: FnId) => readonly FnId[]): void {
  const given: Lent = new Map();
  for (const body of bodies) {
    const taken = [...takenParts(cx, body, new Aliases(cx, body))].filter((param) => lent.get(body.fn.id)?.has(param) === true);
    if (taken.length === 0) continue;
    given.set(body.fn.id, new Set(taken));
    for (const param of taken) setBinding(body.fn, param, "value");
  }
  // What a trial shows depends on the parameters of the function and on those of the functions it calls.
  const pending = new Set(given.size > 0 ? bodies.map(({ fn }) => fn.id) : []);
  const refuse = (fn: FnId, param: MirLocalId): void => {
    if (given.get(fn)?.delete(param) !== true) return;
    setBinding(cx.program.fns.get(fn), param, "ref");
    for (const other of [fn, ...callers(fn)]) pending.add(other);
  };

  // A parameter that is lent again can keep a value in its place elsewhere, so the trials repeat until none is refused.
  while (pending.size > 0) {
    for (const body of bodies) {
      if (!pending.delete(body.fn.id)) continue;
      const own = given.get(body.fn.id) ?? new Set();
      const calls = [...calledFns(body.fn)].some((callee) => (given.get(callee)?.size ?? 0) > 0);
      if (own.size === 0 && !calls) continue;
      const trial = copyOf(body);
      const flows = new Flows(cx, trial, effects);
      takeOwnership(cx, trial, flows);
      readAhead(cx, trial, flows);
      const flow = flows.now;
      const saved = savedParts(cx, trial, flow);
      for (const param of [...own]) if (!saved.has(param)) refuse(body.fn.id, param);
      for (const [callee, param] of keptArguments(cx, trial, flow, given)) refuse(callee, param);
    }
  }
  for (const [fn, params] of given) for (const param of params) lent.get(fn)?.delete(param);
}

/** The parameters the body takes the whole or a part of, the element of a loop included. */
function takenParts(cx: OwnershipContext, { fn, block }: Body, aliases: Aliases): ReadonlySet<MirLocalId> {
  const taken = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => {
    for (const { operand, role } of usesOf(cx, fn, stmt)) {
      const root = role !== "consume" || operand.kind === "const" ? null : rootLocal(aliases.resolve(operand.place).place);
      if (root !== null && fn.params.includes(root)) taken.add(root);
    }
  });
  return taken;
}

/** The parameters at least one part of which leaves without a copy. */
export function savedParts(cx: OwnershipContext, { fn, block }: Body, flow: Flow): ReadonlySet<MirLocalId> {
  const saved = new Set<MirLocalId>();
  const leaves = (place: Place) => {
    const root = rootLocal(flow.aliases.resolve(place).place);
    if (root !== null) saved.add(root);
  };
  const isOwned = (local: MirLocalId) => fn.locals.get(local).binding === "value" && !cx.copyable(fn.locals.get(local).ty);
  forEachStmt(block, (stmt) => {
    for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      const given = flow.give(operand.place, { kind: "after", stmt }, { index });
      if (given !== null) leaves(given.place);
    }
    const value = rvalueOf(stmt);
    if (value?.kind === "take") leaves(value.place);
    // The payload leaves with the match, and the elements with the loop.
    if (stmt.kind === "match" && bindsOf(stmt).some(({ local }) => isOwned(local))) leaves(stmt.scrutinee);
    if (stmt.kind === "forEach" && stmt.source.kind !== "const" && isOwned(stmt.item)) leaves(stmt.source.place);
  });
  return saved;
}

/** The arguments for the parameters in question that have to stay where they are, as the function called and its parameter. */
function keptArguments(cx: OwnershipContext, { block }: Body, flow: Flow, given: Lent): readonly (readonly [FnId, MirLocalId])[] {
  const kept: (readonly [FnId, MirLocalId])[] = [];
  forEachStmt(block, (stmt) => {
    const value = rvalueOf(stmt);
    if (value?.kind !== "call") return;
    const { id, params } = cx.program.fns.get(value.fn);
    value.args.forEach((arg, index) => {
      const param = params[index];
      if (param === undefined || arg.kind === "const" || given.get(id)?.has(param) !== true) return;
      if (flow.give(arg.place, { kind: "after", stmt }, { index }) === null) kept.push([id, param]);
    });
  });
  return kept;
}

/** The effects of a function are known by its id, which the copy has too. */
function copyOf({ fn, block }: Body): Body {
  const locals = new IndexVec<MirLocalId, MirLocal>();
  for (const local of fn.locals) locals.push({ ...local });
  const body = structuredClone(block);
  const copy: MirFn = { ...fn, locals, body };
  return { fn: copy, block: body };
}
