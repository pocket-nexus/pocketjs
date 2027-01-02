/**
 * How each function receives the values it is passed. A parameter the body only inspects,
 * or takes copies of parts from, is lent. One the body changes or gives on as a whole is
 * passed by value: the caller gives its own away where it can, and copies it otherwise.
 *
 * Every parameter starts as lent, and each that needs ownership can make others need it,
 * so the result is the least solution over the call graph. A lent parameter the body takes
 * parts from is passed by value after all where that saves the copies: see parts.ts.
 */

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId } from "../../support/ids.ts";
import type { MirFn, MirFnRole, MirProgram, Projection } from "../../mir/nodes.ts";
import { forEachRvalue, forEachStmt } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { callersIn } from "./call-graph.ts";
import { type Body, bodyOf, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import { giveParts } from "./parts.ts";
import type { Specialiser } from "./specialise.ts";
import { usesOf } from "./uses.ts";

/** Sets the binding of every parameter that holds a value. The bodies are in the form of normalise.ts. */
export function chooseParams(cx: OwnershipContext, effects: CallEffects, specialiser: Specialiser): void {
  const lent = lendAll(cx);
  const bodies = () => [...cx.program.fns].flatMap((fn) => bodyOf(fn) ?? []);
  const callers = callersIn(cx.program);
  // Whether a body uses a parameter up, and whether a reference in it saves a copy, depends on how the functions it calls receive theirs.
  const pending = new Set(bodies().map(({ fn }) => fn.id));
  const unsettled = new Set([...pending].filter((id) => cx.cursorsOf(id).size > 0));
  const own = (id: FnId, param: MirLocalId): void => {
    if (lent.get(id)?.delete(param) !== true) return;
    setBinding(cx.program.fns.get(id), param, "value");
    for (const caller of callers(id)) {
      pending.add(caller);
      if (cx.cursorsOf(caller).size > 0) unsettled.add(caller);
    }
  };
  // Each round takes the reference from a parameter or from a cursor, and none gets one back.
  while (pending.size + unsettled.size > 0) {
    for (const body of bodies()) if (pending.delete(body.fn.id)) for (const param of ownedRoots(cx, body)) own(body.fn.id, param);
    if (pending.size > 0) continue;
    for (const id of unsettled) {
      unsettled.delete(id);
      const refused = specialiser.settle(id);
      if (refused.size === 0) continue;
      pending.add(id);
      for (const cursor of refused) own(id, cursor);
    }
  }
  giveParts(cx, effects, bodies(), lent, callers);
  for (const [fn, params] of lent) cx.setLent(fn, params);
}

/** By function, the parameters that hold a value and are passed by reference. */
export type Lent = Map<FnId, Set<MirLocalId>>;

function lendAll(cx: OwnershipContext): Lent {
  const fixed = namedOutsideCalls(cx.program);
  const lent: Lent = new Map();
  for (const fn of cx.program.fns) {
    if (fn.body === null || !isCalledOnly(fn.role) || fixed.has(fn.id)) continue;
    const params = fn.params.filter((param) => fn.locals.get(param).binding === "value" && !cx.copyable(fn.locals.get(param).ty));
    for (const param of params) setBinding(fn, param, "ref");
    lent.set(fn.id, new Set(params));
  }
  return lent;
}

/** A function of the role is reached through calls alone. The others have the signature the runtime expects. */
export function isCalledOnly(role: MirFnRole): boolean {
  switch (role) {
    case "function":
    case "closure":
    case "dispatch":
      return true;
    case "module-init":
    case "unit-setup":
    case "unit-dispose":
    case "reaction":
    case "refresh":
    case "handler":
    case "task-start":
    case "task-resume":
    case "entry":
    case "extern":
      return false;
    default:
      return unreachable(role, "role");
  }
}

/** The functions the host or the runtime calls with arguments of its own. */
export function namedOutsideCalls(program: MirProgram): ReadonlySet<FnId> {
  const named = new Set<FnId>();
  for (const entry of program.exports) if (entry.kind === "fn") named.add(entry.fn);
  for (const fn of program.fns) {
    forEachRvalue(fn, (value) => {
      if (value.kind === "rt") for (const arg of value.statics) if (arg.kind === "fn") named.add(arg.fn);
    });
  }
  return named;
}

/** The parameters whose value the body writes or uses up as a whole. */
function ownedRoots(cx: OwnershipContext, body: Body): ReadonlySet<MirLocalId> {
  const { fn, block } = body;
  const aliases = new Aliases(cx, body);
  const owned = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => {
    cx.work.count(1);
    for (const { storage, exclusive } of accessesOf(cx, body, aliases, stmt)) {
      const root = exclusive ? rootLocal(storage.place) : null;
      if (root !== null) owned.add(root);
    }
    for (const { operand, role } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      const { place } = aliases.resolve(operand.place);
      const root = rootLocal(place);
      if (root !== null && place.proj.every(isWhole)) owned.add(root);
    }
  });
  return owned;
}

/** Nothing of the value is left over beside the projection. */
export function isWhole({ kind }: Projection): boolean {
  return kind === "some" || kind === "inner" || kind === "variant";
}
