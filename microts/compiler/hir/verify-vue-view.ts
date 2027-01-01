// Typing and structure of the Vue template forms. The rule id is the node kind; a
// deferred position without a thunk is reported as "deferred". Components and slots are
// in `verify-vue-component.ts`.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { VueExpr, VueForExpr, VueIfExpr } from "./ops-vue.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { verifyHostAttrs } from "./verify-host.ts";
import { verifyChildren, verifyContent, verifyKeyValue, verifyTest } from "./verify-view.ts";
import { verifyComponent, verifySlotOutlet } from "./verify-vue-component.ts";

export type VueViewKind = "vue.element" | "vue.text" | "vue.if" | "vue.for" | "vue.component" | "vue.slotOutlet" | "vue.fragment";
type VueViewExpr = Extract<VueExpr, { readonly kind: VueViewKind }>;

export function verifyVueView(cx: VerifyContext, scope: FnScope, expr: VueViewExpr): void {
  const { q, types } = cx;
  cx.expr(expr, expr.kind, expr.ty === types.view, "the result is a view", expr.ty);
  switch (expr.kind) {
    case "vue.element":
      if (expr.key !== null) verifyKeyValue(cx, expr, expr.key);
      verifyHostAttrs(cx, expr, expr.element, expr.attrs);
      if (expr.show !== null) verifyTest(cx, expr, expr.show, "the condition of v-show");
      return verifyChildren(cx, expr, expr.children);
    case "vue.text":
      for (const part of expr.parts) {
        const ty = part.kind === "expr" ? cx.deferred(part.value, "an interpolated value") : null;
        if (ty !== null) cx.expr(expr, expr.kind, q.isDisplayable(ty), "an interpolated value has a text form", ty);
      }
      return;
    case "vue.if":
      return verifyIf(cx, expr);
    case "vue.for":
      return verifyFor(cx, expr);
    case "vue.component":
      return verifyComponent(cx, scope, expr);
    case "vue.slotOutlet":
      return verifySlotOutlet(cx, scope, expr);
    case "vue.fragment":
      return verifyChildren(cx, expr, expr.children);
    default:
      return unreachable(expr, "Vue template form");
  }
}

function verifyIf(cx: VerifyContext, expr: VueIfExpr): void {
  const last = expr.branches.length - 1;
  cx.expr(expr, expr.kind, last >= 0 && expr.branches[0]?.cond !== null, "the first branch has a condition");
  expr.branches.forEach(({ cond, body }, i) => {
    if (cond === null) cx.expr(expr, expr.kind, i === last, "the branch without a condition is the last one");
    else verifyTest(cx, expr, cond, "a condition");
    verifyContent(cx, expr, body, "the content of a branch");
  });
}

function verifyFor(cx: VerifyContext, expr: VueForExpr): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const { row, key, sourceKind } = expr;
  requires(row.kind === "lambda", "the row is a lambda");
  requires(key === null || key.kind === "lambda", "the key is a lambda");
  const source = cx.deferred(expr.source, "the source");
  if (source === null) return;
  const item = itemOf(cx, sourceKind, source);
  if (item === null) return requires(false, sourceKind === "array" ? "the source is an array" : "the source is an integer", source);
  requires(q.isFn(row.ty, [item, types.i32], types.view), `the row is fn(${cx.tyText(item)}, i32) → view`, row.ty);
  if (key !== null) {
    requires(q.isFn(key.ty, [item, types.i32], null), `the key is fn(${cx.tyText(item)}, i32) → K`, key.ty);
    const result = q.as(key.ty, "fn")?.ret;
    if (result !== undefined) requires(q.isComparable(result), "two keys can be compared", result);
  }
}

function itemOf({ q }: VerifyContext, kind: VueForExpr["sourceKind"], source: TyId): TyId | null {
  switch (kind) {
    case "array":
      return q.as(source, "array")?.elem ?? null;
    case "range":
      return q.isInteger(source) ? source : null;
    default:
      return unreachable(kind, "v-for source");
  }
}
