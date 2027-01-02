// Calls: how each argument reaches the callee. What the call does is in `alias-call-effects.ts`.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Context } from "./alias-context.ts";
import type { ArgOp, CallInfo } from "./alias-ops.ts";
import type { Root } from "./alias-paths.ts";
import type { State } from "./alias-state.ts";
import type { Summary } from "./alias-summary.ts";
import type { Transfer } from "./alias-transfer.ts";

// ------------------------------------------------------------------------------------
// Modes
// ------------------------------------------------------------------------------------

/** Whether the function writes through its parameter. The assignment of the variable does not count. */
export function writesLocal(summary: Summary, local: LocalId): boolean {
  return summary.writes.some(({ path, effect }) => path.root.kind === "local" && path.root.local === local && (path.steps.length > 0 || effect !== "slot"));
}

/** Whether the function writes through a captured variable, or assigns it. */
export function writesCaptured(summary: Summary, local: LocalId): boolean {
  return summary.writes.some(({ path }) => path.root.kind === "local" && path.root.local === local);
}

export function paramOf(context: Context, fn: DefId, index: number): LocalId | null {
  const def = context.program.defs.get(fn);
  return def.kind === "fn" ? (def.params[index]?.local ?? null) : null;
}

export function writesParam(context: Context, call: CallInfo, index: number): boolean {
  return call.targets.some((target) => {
    const summary = context.summary(target);
    const param = paramOf(context, target, index);
    return summary !== null && param !== null && writesLocal(summary, param);
  });
}

/** The lambda writes captured values that its environment holds. */
export function writesEnvironment(context: Context, fn: DefId): boolean {
  const def = context.program.defs.get(fn);
  if (def.kind !== "fn" || (def.role !== "lambda" && def.role !== "thunk")) return false;
  const facts = context.closures.lambda(fn);
  const summary = context.summary(fn);
  if (facts.kind !== "escaping" || summary === null) return false;
  return facts.captures.some(({ local, storage }) => storage !== "cell" && writesCaptured(summary, local));
}

/** The place the call returns when the callee is a place function. */
export function returnedPlace(context: Context, call: CallInfo): Extract<Summary["returned"], { readonly kind: "place" }> | null {
  const returned = call.direct === null ? undefined : context.summary(call.direct)?.returned;
  return returned?.kind === "place" ? returned : null;
}

/**
 * Whether the call names the place the callee returns. Where the callee gives its absent
 * parameter a value, the result is a part of the argument or a part of that new value, so
 * it is a value, and a second name of the argument when the argument is present.
 */
export function namesResult(context: Context, call: CallInfo): boolean {
  const { direct } = call;
  const root = returnedPlace(context, call)?.path.root;
  if (root === undefined || direct === null) return false;
  if (root.kind !== "local" || context.summary(direct)?.filled.includes(root.local) !== true) return true;
  return !call.unsure.some((index) => paramOf(context, direct, index) === root.local);
}

/**
 * An argument the callee writes through, or returns a part of, is the caller's place. Any
 * other argument is a value.
 */
function modeOf(context: Context, { call, slot }: ArgOp): "written" | "named" | "value" {
  switch (slot.kind) {
    case "param": {
      if (writesParam(context, call, slot.index)) return "written";
      const root = returnedPlace(context, call)?.path.root;
      return root?.kind === "local" && call.direct !== null && paramOf(context, call.direct, slot.index) === root.local ? "named" : "value";
    }
    case "capture":
      return "named";
    case "env":
      return call.targets.some((target) => writesEnvironment(context, target)) ? "written" : "value";
    default:
      return unreachable(slot, "argument slot");
  }
}

/** The callee stores the argument somewhere, or returns it. */
function isKept(context: Context, { call, slot }: ArgOp): boolean {
  if (slot.kind !== "param") return false;
  return call.targets.some((target) => {
    const param = paramOf(context, target, slot.index);
    const isParam = (root: Root): boolean => (root.kind === "old" ? isParam(root.of) : root.kind === "local" && root.local === param);
    const summary = context.summary(target);
    return summary !== null && (summary.dups.some(({ a, b }) => isParam(a.root) || isParam(b.root)) || (summary.returned.kind === "place" && isParam(summary.returned.path.root)));
  });
}

/** The callee only looks at the argument: it does not keep the object, and its variable names nothing else. */
function canLend(context: Context, op: ArgOp): boolean {
  const { call, slot } = op;
  if (isKept(context, op)) return false;
  return slot.kind !== "param" || call.targets.every((target) => {
    const param = paramOf(context, target, slot.index);
    return param === null || !context.isAssigned(param);
  });
}

/**
 * Gives the temporary of an argument its object. A value the callee only looks at is the
 * object in the caller's place, as in JavaScript, as long as nothing the callee writes can
 * be a part of it that the callee reads: `recordOverlaps` tests that, and where it does not
 * hold the temporary gets a value of its own in the next round (`Context.isAlias`).
 *
 * An argument after this one can write the object: `show(s, next(s))`. The write is one to a
 * part of the named place, and the callee reads the one object after it, as in JavaScript.
 * Where the later argument puts another object in the place, or moves the element it is, the
 * name ends (`judge`), and the temporary gets a value too.
 */
export function passArgument(run: Transfer, state: State, op: ArgOp): void {
  const { local, src, span, call } = op;
  const source = run.resolve(state, src);
  const mode = modeOf(run.context, op);
  const temporary = run.temporaryOf(source);
  if (mode === "written" && op.chosen && temporary !== null) {
    const places = state.shares(source.path).map(({ other, cause }) => ({ other, cause }));
    if (places.some(({ other }) => other.root.kind !== "old")) run.issues?.push({ kind: "chosen", span, call, places });
    state.filterDups(({ a, b }) => a.root !== temporary && b.root !== temporary);
  }
  const isPlace = mode !== "value" || (temporary === null && canLend(run.context, op) && run.context.isAlias(local));
  // An argument of another type is a new value, also for a union of some of the members.
  if (isPlace && source.conversion === "none") {
    const place = run.name(state, src, span);
    run.passed(local);
    run.log({ kind: "bind", local });
    state.aliases.set(local, place);
    return;
  }
  state.aliases.delete(local);
  run.assign(state, run.slotOf(local), isKept(run.context, op) ? src : { ...src, exprs: [] }, { span, origin: "passed", local: null, width: false, inside: null });
}

/** The callee neither writes the argument nor returns a part of it. */
export function isValueArgument(context: Context, op: ArgOp): boolean {
  return modeOf(context, op) === "value";
}

/** Whether the argument is a value although its temporary names the caller's place. */
export function isLent(run: Transfer, call: CallInfo, temporary: LocalId): boolean {
  const op = argumentOf(run, temporary);
  return op !== null && op.call === call && modeOf(run.context, op) === "value";
}

export function argumentOf({ fn }: Transfer, temporary: LocalId): ArgOp | null {
  return fn.args.get(temporary) ?? null;
}
