// Calls: the objects given to a callee, the variables its lambdas use, and the call.

import type { HirCallExpr, HirExpr } from "../hir/nodes.ts";
import { changesAbsence } from "../hir/visit.ts";
import { unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { lowerExpr } from "./alias-build-exprs.ts";
import { settled, valueNow } from "./alias-build-positions.ts";
import type { Builder } from "./alias-build.ts";
import type { ArgOp, CallInfo, IndexExpr, Ref } from "./alias-ops.ts";
import type { Callee, CallbackCallee, StaticTarget } from "./closure-facts.ts";

type BoundLambda = CallInfo["lambdas"][number];

export function lowerCall(b: Builder, expr: HirCallExpr): Ref | null {
  const { closures } = b;
  const callee = closures.callee(expr.id);
  const bound = expr.args.map((_, index) => closures.argBinding(expr.id, index));
  const call = newCall(b, expr.id, callee, runs(b, expr.callee), bound, expr.ty);
  const env = environmentOf(b, callee, expr.callee);
  if (env !== null) passEnvironment(b, call, env, expr.callee);
  expr.args.forEach((arg, index) => {
    const src = bound[index] === null ? lowerExpr(b, arg) : null;
    call.indices.push(b.isPosition(arg.ty) ? givenPosition(b, arg) : null);
    if (canBeAbsent(b, arg)) call.unsure.push(index);
    call.args.push(src === null && !passesAbsent(b, arg, bound[index] ?? null) ? null : argument(b, call, index, src ?? b.fresh(arg.ty, arg.span), arg));
  });
  const result = finishCall(b, call, expr.ty, expr.span);
  // The callee does not return: nothing that follows runs.
  if (b.types.get(expr.ty).kind === "never") b.jump();
  return result;
}

/**
 * The position an integer argument gives. A later argument, or the callee, can assign the
 * variable in it, and the parameter keeps the value the argument had.
 */
function givenPosition(b: Builder, arg: HirExpr): IndexExpr {
  const value = valueNow(b, arg);
  return value.kind === "affine" && value.base !== null && b.isAssigned(value.base) ? settled(b, value, arg) : value;
}

/** An absent argument is a value the callee can fill (`p ??= v`): the caller holds it in a temporary. */
function passesAbsent(b: Builder, arg: HirExpr, binding: StaticTarget | null): boolean {
  return binding === null && b.holdsObjects(arg.ty);
}

function canBeAbsent(b: Builder, arg: HirExpr): boolean {
  if (arg.kind === "seq") return canBeAbsent(b, arg.value);
  return b.types.get(arg.ty).kind === "option" && !(arg.kind === "coerce" && arg.how === "some");
}

function argument(b: Builder, call: CallInfo, index: number, src: Ref, arg: HirExpr): LocalId {
  const local = b.temporary(arg.ty);
  b.emit({ kind: "arg", span: arg.span, call, slot: { kind: "param", index }, local, src, chosen: isChoice(b, arg) });
  return local;
}

/** Whether the expression yields one of several values. */
function isChoice(b: Builder, expr: HirExpr): boolean {
  if (expr.kind === "logical" && expr.op === "coalesce") return !changesAbsence(b.types, expr) || isChoice(b, expr.left);
  return expr.kind === "cond" || ((expr.kind === "coerce" || expr.kind === "narrow" || expr.kind === "seq") && isChoice(b, expr.value));
}

/** The value a dynamic callee is; null when the callee has no environment of its own. */
function environmentOf(b: Builder, callee: Callee, expr: HirExpr): Ref | null {
  switch (callee.kind) {
    case "direct":
      // A running closure uses its own variables; any other escaping lambda is created here.
      return expr.kind === "lambda" && !runs(b, expr) ? lowerExpr(b, expr) : null;
    case "param":
      return b.closures.staticParam(callee.param)?.dynamic === false ? null : b.local(callee.param);
    case "class":
      return lowerExpr(b, expr) ?? b.fresh(expr.ty, expr.span);
    default:
      return unreachable(callee, "callee");
  }
}

function passEnvironment(b: Builder, call: CallInfo, src: Ref, callee: HirExpr): void {
  const local = b.temporary(callee.ty);
  call.env = local;
  b.emit({ kind: "arg", span: callee.span, call, slot: { kind: "env" }, local, src, chosen: isChoice(b, callee) });
}

/** What the lambdas behind a static function value are. */
function lambdasOf(b: Builder, target: StaticTarget | null): readonly BoundLambda[] {
  if (target === null) return [];
  switch (target.kind) {
    case "function":
      return [];
    case "lambda":
      return [{ def: target.def, foreign: false }];
    case "param": {
      const bindings = b.closures.staticParam(target.param)?.bindings ?? [];
      return bindings.filter((def) => isLambda(b, def)).map((def) => ({ def, foreign: true }));
    }
    default:
      return unreachable(target, "static target");
  }
}

function isLambda(b: Builder, id: DefId): boolean {
  const def = b.program.defs.get(id);
  return def.kind === "fn" && (def.role === "lambda" || def.role === "thunk");
}

function newCall(b: Builder, expr: ExprId, callee: CallbackCallee, running: boolean, bound: readonly (StaticTarget | null)[], result: TyId): CallInfo {
  const calleeTarget = calleeBinding(b, callee, running);
  return {
    expr,
    targets: b.closures.targets(callee),
    direct: callee.kind === "direct" ? callee.def : null,
    args: [],
    indices: [],
    unsure: [],
    env: null,
    lambdas: [...lambdasOf(b, calleeTarget), ...bound.flatMap((target) => lambdasOf(b, target))],
    captures: [],
    repeats: bound.some((target) => target !== null),
    result: b.temporary(result),
  };
}

/** The expression names the closure being run, whose variables are those of this function. */
function runs(b: Builder, callee: HirExpr): boolean {
  return callee.kind === "lambda" && b.closures.isRunningClosure(callee.id);
}

/** The static function a callee stands for. An escaping lambda that is called while it runs uses its variables as a static one does. */
function calleeBinding(b: Builder, callee: CallbackCallee, running: boolean): StaticTarget | null {
  switch (callee.kind) {
    case "direct":
      return isLambda(b, callee.def) && (running || b.closures.lambda(callee.def).kind === "static") ? { kind: "lambda", def: callee.def } : null;
    case "param":
      return b.closures.staticParam(callee.param) === null ? null : { kind: "param", param: callee.param };
    case "class":
    case "inline":
      return null;
    default:
      return unreachable(callee, "callee");
  }
}

/** Passes the captured variables of the lambdas and runs the call. */
function finishCall(b: Builder, call: CallInfo, ty: TyId, span: Span): Ref | null {
  const captured = new Set<LocalId>();
  for (const { def, foreign } of call.lambdas) {
    if (foreign) continue;
    for (const { local } of b.closures.lambda(def).captures) {
      if (b.closures.isPromoted(local) || b.closures.staticParam(local)?.dynamic === false || !b.holdsObjects(b.paths.localType(local))) continue;
      captured.add(local);
    }
  }
  for (const local of captured) {
    const temp = b.temporary(b.paths.localType(local));
    call.captures.push({ local, temp });
    const arg: ArgOp = { kind: "arg", span, call, slot: { kind: "capture", captured: local }, local: temp, src: b.local(local), chosen: false };
    b.emit(arg);
  }
  for (const { def, foreign } of call.lambdas) if (!foreign) b.mark({ kind: "closure", def }, span);
  b.emit({ kind: "call", span, call });
  return b.holdsObjects(ty) ? { ...b.local(call.result), exprs: [call.expr] } : null;
}

export interface CallbackArg {
  /** Null for a value that holds no object. */
  readonly ref: Ref | null;
  readonly ty: TyId;
  readonly index?: IndexExpr;
}

/** A call of a function value with objects that are in places already: what an intrinsic does with a callback. */
export function callWith(b: Builder, expr: ExprId, callee: CallbackCallee, args: readonly CallbackArg[], callback: HirExpr, result: TyId, span: Span): Ref | null {
  const call = newCall(b, expr, callee, runs(b, callback), [], result);
  if (callee.kind === "class" || (callee.kind === "param" && b.closures.staticParam(callee.param)?.dynamic !== false)) {
    passEnvironment(b, call, lowerExpr(b, callback) ?? b.fresh(callback.ty, callback.span), callback);
  } else if (callee.kind === "direct" && callback.kind === "lambda" && !runs(b, callback)) {
    const env = lowerExpr(b, callback);
    if (env !== null) passEnvironment(b, call, env, callback);
  }
  args.forEach(({ ref, ty, index }, i) => {
    call.indices.push(index ?? null);
    if (ref === null) return void call.args.push(null);
    const local = b.temporary(ty);
    b.emit({ kind: "arg", span, call, slot: { kind: "param", index: i }, local, src: ref, chosen: false });
    call.args.push(local);
  });
  return finishCall(b, call, result, span);
}
