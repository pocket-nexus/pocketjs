// A function value where a function of another type is expected.
import type ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { findCoercion } from "../../hir/verify-coerce.ts";
import type { TyId } from "../../support/ids.ts";
import { admits } from "../../types/absence.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isNumeric, type TyOf } from "../../types/ty.ts";
import { absentValue, canBe } from "./absence.ts";
import { coerceTo } from "./coerce.ts";
import { FnContext } from "./context.ts";

type FnTy = TyOf<"fn">;

/**
 * The wrapper of `HirCallExpr`: a lambda of the function type `expected` that calls `value`,
 * which has another function type JavaScript accepts in its place (fewer parameters, a
 * result that is dropped, a parameter of a wider type). `value` is evaluated once, where
 * the wrapper is made. Null when no wrapper converts the one to the other; nothing is
 * reported then.
 */
export function wrapFunction(cx: FnContext, value: HirExpr, expected: TyId, at: ts.Node): HirExpr | null {
  const { types } = cx;
  const from = types.get(value.ty);
  const to = types.get(expected);
  if (from.kind !== "fn" || to.kind !== "fn" || !adapts(types, from, to)) return null;
  const span = cx.span(at);
  return cx.sequence(span, () => {
    // A function of the program is named inside the wrapper, and any other value is captured.
    const isNamed = value.kind === "fnRef" || value.kind === "lambda";
    const held = isNamed ? null : cx.temp(value, "callee");
    return wrapper(cx, held === null ? () => value : (inner) => inner.hir.localRef(held, span), from, { ty: to, at });
  });
}

/** `callee` is asked once. */
function wrapper(cx: FnContext, callee: (inner: FnContext) => HirExpr, from: FnTy, { ty: to, at }: { readonly ty: FnTy; readonly at: ts.Node }): HirExpr {
  const { hir, types, module } = cx;
  const span = cx.span(at);
  const signature = { typeParams: [], params: to.params, ret: to.ret };
  const def = hir.declareFn({ name: "adapter", module: module.id, span, role: "lambda", parent: cx.def, async: to.async, exported: false, signature });
  const inner = new FnContext(module, { def, role: "lambda", parent: cx, inheritsThis: true });
  const locals = to.params.map((ty, i) => inner.local({ name: `arg${i}`, ty, mutable: false, origin: "param", span }));
  const body = inner.block(span, () => {
    const args = from.params.map((ty, i) => {
      const local = locals[i];
      return local === undefined ? omitted(inner, ty, at) : coerceTo(inner, hir.localRef(local, span), ty, at);
    });
    const call = hir.call(callee(inner), args, span);
    const result = from.async && to.async ? hir.await(call, span) : call;
    if (to.ret === types.unit && result.ty !== types.unit) inner.emit(hir.exprStmt(result));
    else inner.emit(hir.return(coerceTo(inner, result, to.ret, at), span));
  });
  hir.defineFn(def, { params: locals.map((local) => ({ local, span })), body, vue: null });
  return hir.lambda(def, span);
}

/** What a function gets for a parameter the expected type does not have: one it declares optional, or its rest. */
function omitted(cx: FnContext, ty: TyId, at: ts.Node): HirExpr {
  const { hir, types } = cx;
  const span = cx.span(at);
  return canBe(cx, ty, "undefined") ? absentValue(cx, "undefined", ty, span) : hir.expr("array", { parts: [] }, ty, span);
}

/** Whether a function of type `from` does the work of one of type `to`. */
function adapts(types: TypeInterner, from: FnTy, to: FnTy): boolean {
  const converts = (source: TyId, target: TyId): boolean => {
    if (source === target) return true;
    const a = types.get(source);
    const b = types.get(target);
    if (a.kind === "fn" && b.kind === "fn") return adapts(types, a, b);
    // The author converts numbers.
    return !(isNumeric(a) && isNumeric(b)) && findCoercion(types, source, target) !== null;
  };
  const passes = from.params.every((param, i) => {
    const given = to.params[i];
    if (given !== undefined) return converts(given, param);
    return admits(types, param, "undefined") || types.get(param).kind === "array";
  });
  // An async function in place of a plain one starts a task that nothing waits for.
  const isAsync = from.async === to.async || (from.async && to.ret === types.unit);
  return passes && isAsync && (to.ret === types.unit || converts(from.ret, to.ret));
}
