/**
 * How each function receives the values it is passed. A parameter the body only inspects,
 * or takes copies of parts from, is lent. One the body changes or gives on as a whole is
 * passed by value: the caller gives its own away where it can, and copies it otherwise.
 *
 * Every parameter starts as lent, and each that needs ownership can make others need it,
 * so the result is the least solution over the call graph.
 */

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId } from "../../support/ids.ts";
import type { MirFn, MirFnRole, MirProgram, Projection } from "../../mir/nodes.ts";
import { forEachRvalue, forEachStmt } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { type Body, bodyOf, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { usesOf } from "./uses.ts";

/** Sets the binding of every parameter that holds a value. The bodies are in the form of normalise.ts. */
export function chooseParams(cx: OwnershipContext, effects: CallEffects): void {
  const lent = lendAll(cx);
  const bodies = [...cx.program.fns].flatMap((fn) => bodyOf(fn) ?? []);
  for (let changed = true; changed; ) {
    changed = false;
    for (const body of bodies) {
      for (const param of ownedRoots(cx, body)) {
        if (lent.get(body.fn.id)?.delete(param) !== true) continue;
        setBinding(body.fn, param, "value");
        changed = true;
      }
    }
  }
  giveArrays(cx, effects, bodies, lent);
  for (const [fn, params] of lent) cx.setLent(fn, params);
}

type Lent = Map<FnId, Set<MirLocalId>>;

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
function isCalledOnly(role: MirFnRole): boolean {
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
function isWhole({ kind }: Projection): boolean {
  return kind === "some" || kind === "inner" || kind === "variant";
}

/**
 * A lent array whose elements the body uses up one by one costs a copy of each. Where
 * every caller can give the array away it is passed by value.
 */
function giveArrays(cx: OwnershipContext, effects: CallEffects, bodies: readonly Body[], lent: Lent): void {
  const given = new Map<FnId, Set<MirLocalId>>();
  for (const { fn, block } of bodies) {
    const arrays = usedUpArrays(cx, { fn, block }).filter((param) => lent.get(fn.id)?.has(param) === true);
    if (arrays.length > 0) given.set(fn.id, new Set(arrays));
  }
  const bind = (fn: MirFn, params: Iterable<MirLocalId>, binding: "value" | "ref") => {
    for (const param of params) setBinding(fn, param, binding);
  };
  for (const [fn, params] of given) bind(cx.program.fns.get(fn), params, "value");

  for (let changed = given.size > 0; changed; ) {
    changed = false;
    for (const body of bodies) {
      const flow = new Flow(cx, body, effects);
      forEachStmt(body.block, (stmt) => {
        const value = stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval" ? stmt.value : null;
        if (value?.kind !== "call") return;
        const callee = cx.program.fns.get(value.fn);
        value.args.forEach((arg, i) => {
          const param = callee.params[i];
          if (param === undefined || arg.kind === "const" || given.get(callee.id)?.has(param) !== true) return;
          if (flow.give(arg.place, { kind: "after", stmt }) !== null) return;
          given.get(callee.id)?.delete(param);
          bind(callee, [param], "ref");
          changed = true;
        });
      });
    }
  }
  for (const [fn, params] of given) for (const param of params) lent.get(fn)?.delete(param);
}

/** The parameters a loop runs over whose elements its body takes. */
function usedUpArrays(cx: OwnershipContext, body: Body): readonly MirLocalId[] {
  const { fn, block } = body;
  const aliases = new Aliases(cx, body);
  const items = new Map<MirLocalId, MirLocalId>();
  const found: MirLocalId[] = [];
  forEachStmt(block, (stmt) => {
    if (stmt.kind === "forEach" && stmt.source.kind !== "const") {
      const { place } = aliases.resolve(stmt.source.place);
      const root = rootLocal(place);
      if (root !== null && place.proj.every(isWhole)) items.set(stmt.item, root);
    }
    for (const { operand, role } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      for (const local of aliases.resolve(operand.place).via) {
        const array = items.get(local);
        if (array !== undefined) found.push(array);
      }
    }
  });
  return found;
}
