// Typing and structure of the Solid views. The rule id is the node kind; a deferred
// position without a thunk is reported as "deferred".

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { SolidComponentExpr, SolidExpr, SolidForExpr, SolidMatch, SolidShowExpr, SolidSwitchExpr } from "./ops-solid.ts";
import type { VerifyContext } from "./verify-context.ts";
import { verifyChildren, verifyContent, verifyHostAttrs, verifyTest } from "./verify-view.ts";

export type SolidViewKind =
  | "solid.element"
  | "solid.text"
  | "solid.insert"
  | "solid.cond"
  | "solid.fragment"
  | "solid.component"
  | "solid.show"
  | "solid.switch"
  | "solid.for"
  | "solid.provider";
type SolidViewExpr = Extract<SolidExpr, { readonly kind: SolidViewKind }>;

export function verifySolidView(cx: VerifyContext, expr: SolidViewExpr): void {
  const { types } = cx;
  cx.expr(expr, expr.kind, expr.ty === types.view, "the result is a view", expr.ty);
  switch (expr.kind) {
    case "solid.element":
      verifyHostAttrs(cx, expr, expr.element, expr.attrs);
      return verifyChildren(cx, expr, expr.children);
    case "solid.text":
      return;
    case "solid.insert": {
      const ty = cx.valueOf(expr.value, expr.bound, "the inserted value");
      if (ty !== null) cx.expr(expr, expr.kind, ty === types.view, "the inserted value is a view", ty);
      return;
    }
    case "solid.cond":
      verifyTest(cx, expr, expr.test, "the condition");
      verifyContent(cx, expr, expr.then, "the first branch");
      if (expr.else !== null) verifyContent(cx, expr, expr.else, "the second branch");
      return;
    case "solid.fragment":
      return verifyChildren(cx, expr, expr.children);
    case "solid.component":
      return verifyComponent(cx, expr);
    case "solid.show":
      verifyRegion(cx, expr, expr);
      return verifyFallback(cx, expr);
    case "solid.switch":
      for (const match of expr.matches) verifyRegion(cx, expr, match);
      return verifyFallback(cx, expr);
    case "solid.for":
      return verifyFor(cx, expr);
    case "solid.provider": {
      const inner = cx.q.contextValue(expr.context.ty);
      if (inner === null) cx.expr(expr, expr.kind, false, "the operand is a context", expr.context.ty);
      else cx.expr(expr, expr.kind, expr.value.ty === inner, `the value has the type ${cx.tyText(inner)} of the context`, expr.value.ty);
      return verifyContent(cx, expr, expr.children, "the children");
    }
    default:
      return unreachable(expr, "Solid view");
  }
}

function verifyFallback(cx: VerifyContext, expr: SolidShowExpr | SolidSwitchExpr | SolidForExpr): void {
  if (expr.fallback !== null) verifyContent(cx, expr, expr.fallback, "the fallback");
}

/**
 * The condition of a `Show` or `Match` and its content: a thunk of a view, or a function
 * of the value the condition proved present. A value that is no option is its own type
 * without the falsy cases.
 */
function verifyRegion(cx: VerifyContext, expr: SolidShowExpr | SolidSwitchExpr, { when, keyed, children }: Pick<SolidMatch, "when" | "keyed" | "children">): void {
  const { q, types } = cx;
  const value = cx.deferred(when, "the condition");
  const [param] = q.fnOf(children.ty, 1)?.params ?? [];
  if (param === undefined) return verifyContent(cx, expr, children, "the children");
  cx.expr(expr, expr.kind, q.isFn(children.ty, [param], types.view), "the children give a view", children.ty);
  if (value === null) return;
  const present = q.withoutOption(value);
  cx.expr(expr, expr.kind, keyed ? param === present : q.isFn(param, [], present), `the parameter of the children is ${keyed ? "the value" : "an accessor"} of ${cx.tyText(present)}`, param);
}

function verifyFor(cx: VerifyContext, expr: SolidForExpr): void {
  const { q, types } = cx;
  const { flavor, by, children } = expr;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  requires((by !== null) === (flavor === "keyed"), 'a list has a key function exactly when its flavor is "keyed"');
  verifyFallback(cx, expr);
  const list = cx.deferred(expr.each, "the source");
  if (list === null) return;
  const item = q.as(q.withoutOption(list), "array")?.elem ?? null;
  if (item === null) return requires(false, "the source is an array or an option of one", list);
  if (by !== null) requires(q.fnOf(by.ty, 1)?.params[0] === item, `the key function takes ${cx.tyText(item)}`, by.ty);

  const row = q.fnOf(children.ty, 2);
  const [first, second] = row?.params ?? [];
  if (row?.ret !== types.view || first === undefined || second === undefined) return requires(false, "the children are fn(item, index) → view", children.ty);
  const byValue = flavor === "for";
  requires(byValue ? first === item : q.isFn(first, [], item), `the first parameter of the children is ${byValue ? "" : "an accessor of "}${cx.tyText(item)}`, first);
  const atFixedPosition = flavor === "index";
  requires(atFixedPosition ? second === types.i32 : q.isFn(second, [], types.i32), `the second parameter of the children is ${atFixedPosition ? "" : "an accessor of "}the position, an i32`, second);
}

function verifyComponent(cx: VerifyContext, expr: SolidComponentExpr): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const fn = q.as(expr.callee.ty, "fn");
  if (fn === null || fn.async || fn.params.length > 1 || fn.ret !== types.view) return requires(false, "the callee is fn(props) → view, or fn() → view", expr.callee.ty);
  const [props] = fn.params;
  const fields = props === undefined ? [] : cx.fieldsOf(props);
  if (fields === null) return requires(false, "the parameter of the callee is a props object", props);

  const given = new Set<string>();
  let spreads = false;
  for (const init of expr.props) {
    switch (init.kind) {
      case "prop": {
        given.add(init.name);
        const ty = cx.valueOf(init.value, init.getter, `the prop ${init.name}`);
        const field = fields.find((f) => f.name === init.name);
        // A component without a parameter ignores what it is given.
        if (field === undefined) requires(props === undefined, `the component has a prop ${init.name}`, props);
        // The value of an optional prop may be given as it is or as an option.
        else if (ty !== null) requires(ty === field.ty || q.isValueOf(ty, field), `the value of the prop ${init.name} has the type ${cx.tyText(field.ty)}`, ty);
        break;
      }
      case "spread":
        spreads = true;
        requires(cx.fieldsOf(init.value.ty) !== null, "a spread value is an object", init.value.ty);
        break;
      default:
        unreachable(init, "Solid prop");
    }
  }
  for (const field of fields) requires(spreads || field.optional || given.has(field.name), `the required prop ${field.name} is given`);
}
