// Calls: the three kinds of callee, the functions a call binds to parameters, captured
// variables, the modes of the parameters and the results of place functions.
//
// A method is a call like any other: its receiver is argument 0.

import type { HirCallExpr, HirExpr } from "../hir/nodes.ts";
import { isPlaceExpr } from "../hir/visit.ts";
import type { Operand } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import { type Arg, type BoundFn, operandValue, type ParamAbi, type PlaceRef } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { hasEffect, keepAcross, lowerExpr } from "./expr.ts";
import type { Instance } from "./instances.ts";
import { callFn, passedTo } from "./invoke.ts";
import { placeholder } from "./optional-params.ts";
import { asResult, hold, holdAcross } from "./notes.ts";
import { lowerPlace } from "./place.ts";
import { globalTarget, placeOfCall } from "./result.ts";
import { optionalOf, refOf, valueOf } from "./targets.ts";

/** What a call yields: a value, or the place a place function selected. */
type CallResult = { readonly kind: "value"; readonly operand: Operand } | { readonly kind: "place"; readonly ref: PlaceRef };

/** The value of a call. */
export function lowerCall(cx: FnCx, expr: HirCallExpr): Operand {
  const result = call(cx, expr);
  return result.kind === "value" ? result.operand : valueOf(cx, result.ref);
}

/** The location a call names: that of a place function, or the temporary that holds a new value. */
export function lowerCallPlace(cx: FnCx, expr: HirCallExpr): PlaceRef {
  const result = call(cx, expr);
  return result.kind === "place" ? result.ref : refOf(cx, operandValue(result.operand));
}

function call(cx: FnCx, expr: HirCallExpr): CallResult {
  const { closures, closureValues } = cx.shared;
  const callee = closures.callee(expr.id);
  switch (callee.kind) {
    case "direct":
      return callBound(cx, expr, cx.boundFn(callee.def));
    case "param": {
      const fn = cx.resolve({ kind: "param", param: callee.param });
      if (fn !== null) return callBound(cx, expr, fn);
      return { kind: "value", operand: closureValues.call(cx, callee.class, ...calleeAndArgs(cx, expr)) };
    }
    case "class":
      return { kind: "value", operand: closureValues.call(cx, callee.class, ...calleeAndArgs(cx, expr)) };
    default:
      return unreachable(callee, "callee");
  }
}

/** A call of a known function: of its instance for the functions the call binds to parameters. */
function callBound(cx: FnCx, expr: HirCallExpr, fn: BoundFn): CallResult {
  const { closures, instances } = cx.shared;
  const statics = expr.args.map((_, i) => {
    const binding = closures.argBinding(expr.id, i);
    return binding === null ? null : cx.resolve(binding);
  });
  const instance = instances.request(fn, statics, "direct", expr.span);
  const { result } = instance;
  // The caller names a part of the argument at the root, so it is a place also where the callee only reads it.
  const root = result.kind === "place" && result.root.kind === "param" ? result.root.index : null;
  const args = lowerArgs(cx, expr.args, (i) => {
    const abi = instance.params[i] ?? bug("an argument without a parameter");
    return abi.kind === "static" ? "static" : isLocated(abi) || i === root ? "place" : "value";
  });
  if (result.kind === "value") return { kind: "value", operand: callFn(cx, instance.fn, passedTo(instance, args)) };
  if (result.root.kind === "global") {
    const ref = placeOfCall(cx, result, globalTarget(cx, result.root.def), callFn(cx, instance.fn, passedTo(instance, args)), cx.ty(expr));
    return { kind: "place", ref: asResult(cx, instance.fn, ref) };
  }
  const { index } = result.root;
  // The place outlives the call, so a new value at the root gets its local before it.
  const at = rootOf(cx, instance.params[index], args[index] ?? bug("a place function returns a place of a parameter that holds no value"));
  const passed = (to: Instance) => passedTo(to, args.map((arg, i) => (i === index ? at : arg)));
  if (cx.shared.alias.callResult(expr.id).kind === "value") {
    // Where the argument is absent the function fills its parameter, and the result is that new object.
    const byValue = instances.request(fn, statics, "value", expr.span);
    return { kind: "value", operand: callFn(cx, byValue.fn, passed(byValue)) };
  }
  return { kind: "place", ref: asResult(cx, instance.fn, placeOfCall(cx, result, at, callFn(cx, instance.fn, passed(instance)), cx.ty(expr))) };
}

/** Whether the callee gets a place. A parameter of option type is a flag and a place. */
function isLocated(abi: ParamAbi): boolean {
  return abi.kind === "mut" || abi.kind === "optional";
}

/** The location of the argument that a returned place starts from. An omitted one is storage for the value the callee gives it. */
function rootOf(cx: FnCx, abi: ParamAbi | undefined, arg: Arg): PlaceRef {
  if (abi?.kind !== "optional") return refOf(cx, arg);
  const isOmitted = arg.kind === "operand" && arg.operand.kind === "const" && arg.operand.value.kind === "none";
  if (isOmitted) return { kind: "optional", ty: abi.ty, present: cx.f.bool(false), payload: placeholder(cx, abi.payload), stored: true };
  return optionalOf(cx, refOf(cx, arg));
}

/** The function value and the arguments of a call through a closure class, in order. */
function calleeAndArgs(cx: FnCx, { id, callee, args }: HirCallExpr): readonly [Arg, readonly Arg[]] {
  const self: Arg = isPlaceExpr(callee) ? holdAcross(cx, lowerPlace(cx, callee), args) : operandValue(lowerExpr(cx, callee));
  const lowered = lowerArgs(cx, args, (i) => (cx.shared.alias.argMode(id, i) === "mut" ? "place" : "value"));
  return [self, lowered.map((arg) => arg ?? bug("a call through a function value binds no function"))];
}

/** The arguments of a call from left to right; null where the parameter is bound to a function. */
function lowerArgs(cx: FnCx, exprs: readonly HirExpr[], formOf: (index: number) => "static" | "place" | "value"): readonly (Arg | null)[] {
  return exprs.map((expr, i) => {
    const form = formOf(i);
    if (form === "static") return null;
    // A literal names nothing. An omitted argument stays recognisable as absent.
    const later = exprs.slice(i + 1);
    if (form === "place") return expr.kind === "literal" ? operandValue(lowerExpr(cx, expr)) : holdAcross(cx, lowerPlace(cx, expr), later);
    // The callee reads the object in its place, with what the later arguments write to it.
    const isNamed = cx.shared.tys.isAggregate(cx.ty(expr)) && cx.shared.alias.hold(expr.id) === "place" && later.some((other) => hasEffect(cx, other));
    return isNamed ? hold(cx, lowerPlace(cx, expr)) : operandValue(keepAcross(cx, lowerExpr(cx, expr), later));
  });
}
