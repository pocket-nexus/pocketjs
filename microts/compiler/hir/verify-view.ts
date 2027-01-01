// Rules of the view vocabulary both dialects share: the `view.*` operations, animated
// properties and the parts of views. Host attributes are in `verify-host.ts`.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { NewtypeUnit } from "../types/defs.ts";
import type { HirExpr } from "./nodes.ts";
import type { TaskAnimateExpr, TaskJumpExpr } from "./ops-task.ts";
import type { ViewClassListExpr, ViewExpr } from "./ops-view.ts";
import type { VerifyContext } from "./verify-context.ts";
import type { UnitTypeName } from "./vocab.ts";

export function verifyViewOp(cx: VerifyContext, expr: ViewExpr): void {
  const requires = (ok: boolean, law: string): void => cx.expr(expr, expr.kind, ok, law, expr.ty);
  switch (expr.kind) {
    case "view.classLit":
      return requires(isStyleClass(cx, expr.ty), "the type is StyleClass");
    case "view.classList":
      return verifyClassList(cx, expr);
    case "view.createNodeRef":
      return requires(expr.ty === cx.types.noderef, "the type is a node reference");
    default:
      return unreachable(expr, "view operation");
  }
}

function verifyClassList(cx: VerifyContext, expr: ViewClassListExpr): void {
  const requires = (ok: boolean, law: string, found: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  for (const { value, when } of expr.parts) {
    requires(isStyleClass(cx, value.ty), "a part is a StyleClass", value.ty);
    if (when !== null) requires(when.ty === cx.types.bool, "the condition of a part is a bool", when.ty);
  }
  requires(isStyleClass(cx, expr.ty), "the type is StyleClass", expr.ty);
}

/** The newtype over an integer that holds the id of a style record. */
export function isStyleClass(cx: VerifyContext, id: TyId): boolean {
  const ty = cx.q.as(id, "newtype");
  if (ty === null) return false;
  const { base, unit } = cx.types.newtype(ty.def);
  return unit === "style" && cx.q.isInteger(base);
}

/** The property `prop` of a node is set to `value`. */
export function verifyAnimatable(cx: VerifyContext, expr: TaskAnimateExpr | TaskJumpExpr, prop: string, value: TyId): void {
  const { vocab } = cx.options;
  if (vocab !== undefined) cx.expr(expr, "vocab-animatable", vocab.isAnimatable(prop), `${prop} is an animatable property`);
  const unit = vocab?.styleProp(prop)?.unit;
  const fits = unit === undefined ? cx.q.isNumeric(cx.q.underlying(value)) : isQuantityIn(cx, value, unit);
  cx.expr(expr, expr.kind, fits, `the value of ${prop} is a number${unit ? ` or a ${unit}` : ""}`, value);
}

/** A number, or a newtype over one that measures in `unit`. A null unit admits no newtype. */
export function isQuantityIn({ q, types }: VerifyContext, id: TyId, unit: UnitTypeName | null): boolean {
  const newtype = q.as(id, "newtype");
  if (newtype === null) return q.isNumeric(id);
  return unit !== null && types.newtype(newtype.def).unit === UNITS[unit];
}

/** The unit of the newtype each unit type of the vocabulary stands for. */
const UNITS = { Px: "px", Ms: "ms", Deg: "deg", Color: "color" } as const satisfies Record<UnitTypeName, NewtypeUnit>;

// ------------------------------------------------------------------------------------
// Parts of the views of both dialects
// ------------------------------------------------------------------------------------

/** The nodes that contain views or show content on a condition. */
type HirViewParent = Extract<HirExpr, { readonly kind: `solid.${string}` | `vue.${string}` }>;

/** Each of `children` is a view, evaluated in order where the parent is created. */
export function verifyChildren(cx: VerifyContext, expr: HirViewParent, children: readonly HirExpr[]): void {
  for (const child of children) cx.expr(expr, expr.kind, child.ty === cx.types.view, `a child "${child.kind}" is a view`, child.ty);
}

/** The content of a region: a thunk of a view. */
export function verifyContent(cx: VerifyContext, expr: HirViewParent, content: HirExpr, what: string): void {
  const ty = cx.deferred(content, what);
  if (ty !== null) cx.expr(expr, expr.kind, ty === cx.types.view, `${what} is a view`, ty);
}

/** A condition that is tested again when a value it read has changed: a thunk of a bool. */
export function verifyTest(cx: VerifyContext, expr: HirViewParent, test: HirExpr, what: string): void {
  const ty = cx.deferred(test, what);
  if (ty !== null) cx.expr(expr, expr.kind, ty === cx.types.bool, `${what} is a bool`, ty);
}

/** A key whose change creates the node again: a thunk of a value that can be compared with the last one. */
export function verifyKeyValue(cx: VerifyContext, expr: HirViewParent, key: HirExpr): void {
  const ty = cx.deferred(key, "the key");
  if (ty !== null) cx.expr(expr, expr.kind, cx.q.isComparable(ty), "two keys can be compared", ty);
}
