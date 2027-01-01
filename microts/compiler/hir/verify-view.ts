// Rules of the view vocabulary both dialects share: host attributes, `view.*` operations
// and the names of the host vocabulary.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr } from "./nodes.ts";
import { HOST_ELEMENTS, type HostAttr, type HostElement, type HostStyleEntry, type ViewClassListExpr, type ViewExpr } from "./ops-view.ts";
import type { VerifyContext } from "./verify-context.ts";
import type { HirVocab } from "./verify-rules.ts";
import { isPlaceExpr } from "./visit.ts";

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
function isStyleClass(cx: VerifyContext, id: TyId): boolean {
  const ty = cx.q.as(id, "newtype");
  if (ty === null) return false;
  const { base, unit } = cx.types.newtype(ty.def);
  return unit === "style" && cx.q.isInteger(base);
}

// ------------------------------------------------------------------------------------
// Host attributes
// ------------------------------------------------------------------------------------

/**
 * The attributes of the node `expr`. `element` is null for the attributes a component
 * passes to the root of its child: that element is not known here, so a name has to be
 * one of some element.
 */
export function verifyHostAttrs(cx: VerifyContext, expr: HirExpr, element: HostElement | null, attrs: readonly HostAttr[]): void {
  const { q } = cx;
  const requires = (ok: boolean, law: string, found: TyId): void => cx.expr(expr, "host-attr", ok, law, found);
  const named = (rule: "vocab-attribute" | "vocab-event", what: string, name: string, has: (vocab: HirVocab, element: HostElement) => boolean): void => {
    const { vocab } = cx.options;
    if (vocab === undefined) return;
    const known = (element === null ? HOST_ELEMENTS : [element]).some((candidate) => has(vocab, candidate));
    cx.expr(expr, rule, known, `${element ?? "an element"} has an ${what} ${name}`);
  };
  const attribute = (name: string): void => named("vocab-attribute", "attribute", name, (vocab, on) => vocab.hasAttribute(on, name));
  for (const attr of attrs) {
    switch (attr.kind) {
      case "class": {
        attribute("class");
        const ty = cx.valueOf(attr.value, attr.bound, "the class");
        if (ty !== null) requires(isStyleClass(cx, q.withoutOption(ty)), "a class is a StyleClass or an option of one", ty);
        break;
      }
      case "style":
        attribute("style");
        for (const entry of attr.entries) verifyStyleEntry(cx, expr, entry);
        break;
      case "prop": {
        attribute(attr.name);
        const ty = cx.valueOf(attr.value, attr.bound, `the attribute ${attr.name}`);
        if (ty === null) break;
        const value = q.withoutOption(ty);
        requires(q.isScalar(value) || q.is(value, "bool"), `the attribute ${attr.name} is a scalar or a string`, ty);
        break;
      }
      case "event": {
        named("vocab-event", "event", attr.event, (vocab, on) => vocab.hasEvent(on, attr.event));
        const ty = cx.valueOf(attr.handler, attr.bound, `the handler of ${attr.event}`);
        if (ty !== null) requires(q.is(q.withoutOption(ty), "fn"), `the handler of ${attr.event} is a function or an option of one`, ty);
        break;
      }
      case "ref": {
        const { noderef } = cx.types;
        const { target } = attr;
        const holds = q.optionInner(target.ty) === noderef && isPlaceExpr(target);
        requires(target.ty === noderef || holds, "the target of ref is a node reference, or a place that holds one or nothing", target.ty);
        break;
      }
      default:
        unreachable(attr, "host attribute");
    }
  }
}

function verifyStyleEntry(cx: VerifyContext, expr: HirExpr, entry: HostStyleEntry): void {
  const { q } = cx;
  const property = (name: string, ty: TyId): void => {
    const { vocab } = cx.options;
    if (vocab !== undefined) cx.expr(expr, "vocab-style", vocab.hasStyleProp(name), `${name} is a style property`);
    cx.expr(expr, "host-attr", q.isScalar(q.withoutOption(ty)), `the style property ${name} is a number or a name`, ty);
  };
  switch (entry.kind) {
    case "prop": {
      const ty = cx.valueOf(entry.value, entry.bound, `the style property ${entry.prop}`);
      if (ty !== null) property(entry.prop, ty);
      return;
    }
    case "spread": {
      const ty = cx.valueOf(entry.value, entry.bound, "a spread of style properties");
      if (ty === null) return;
      const fields = cx.fieldsOf(ty);
      if (fields === null) return cx.expr(expr, "host-attr", false, "a spread of style properties is an object", ty);
      for (const field of fields) property(field.name, field.ty);
      return;
    }
    default:
      return unreachable(entry, "style entry");
  }
}

export function verifyAnimatable(cx: VerifyContext, expr: HirExpr, prop: string): void {
  const { vocab } = cx.options;
  if (vocab !== undefined) cx.expr(expr, "vocab-animatable", vocab.isAnimatable(prop), `${prop} is an animatable property`);
}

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
