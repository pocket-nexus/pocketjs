// Values that several expressions read: the value a pattern takes apart.
//
// A place is read again by writing the place again, so that a binding made from a part of
// it is initialised from the place itself and the alias analysis sees what it names. Any
// other value is held in a local.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { FnContext } from "./context.ts";

/** Each call makes one expression for the value. */
export type Reader = () => HirExpr;

/**
 * `repeatable`: nothing that runs between the reads replaces what a place holds or a value
 * its path depends on. Emits the local when one is needed.
 */
export function readerOf(cx: FnContext, value: HirExpr, repeatable: boolean, name = "tmp"): Reader {
  const again = repeatable || isFixedBinding(cx, value) ? placeReader(cx, value) : null;
  if (again !== null) return again;
  const local = cx.temp(value, name);
  return () => cx.hir.localRef(local, value.span);
}

/**
 * The same place again after code that may assign the variables of its path: the object
 * that holds the place is found once. `repeatable` as for `readerOf`. Null for a value
 * that is no place.
 */
export function targetReader(cx: FnContext, place: HirExpr, repeatable: boolean): Reader | null {
  const { hir } = cx;
  const { ty, span } = place;
  if (repeatable) return placeReader(cx, place);
  switch (place.kind) {
    case "narrow": {
      const value = targetReader(cx, place.value, false);
      return value && (() => hir.narrow(place.how, place.proof, value(), ty, span));
    }
    case "coerce": {
      const value = place.how === "newtype-unwrap" ? targetReader(cx, place.value, false) : null;
      return value && (() => hir.coerce(place.how, value(), ty));
    }
    case "field": {
      const object = readerOf(cx, place.object, false, "target");
      return () => hir.expr("field", { object: object(), name: place.name }, ty, span);
    }
    case "tupleField": {
      const object = readerOf(cx, place.object, false);
      return () => hir.expr("tupleField", { object: object(), index: place.index }, ty, span);
    }
    case "index": {
      const object = readerOf(cx, place.object, false);
      const index = selectorReader(cx, place.index);
      return () => hir.expr("index", { object: object(), index: index() }, ty, span);
    }
    case "keyedField": {
      const object = readerOf(cx, place.object, false);
      const key = selectorReader(cx, place.key);
      return () => hir.expr("keyedField", { object: object(), key: key() }, ty, span);
    }
    default:
      // A variable, or a value: nothing around it holds the place.
      return placeReader(cx, place);
  }
}

/** A value that is the same whenever it is read: no code that runs in between makes it another one. */
export function isSettled(cx: FnContext, expr: HirExpr): boolean {
  return expr.kind === "literal" || expr.kind === "enumLit" || expr.kind === "fnRef" || isFixedBinding(cx, expr);
}

/** A binding that is never assigned, seen at any type: no code makes it another object. */
function isFixedBinding(cx: FnContext, expr: HirExpr): boolean {
  if (expr.kind === "narrow" || (expr.kind === "coerce" && expr.how === "newtype-unwrap")) return isFixedBinding(cx, expr.value);
  return expr.kind === "local" && !cx.hir.localInfo(expr.local).mutable;
}

/** Null for a value that is no place, and for a place of a dialect, which is read once. */
function placeReader(cx: FnContext, expr: HirExpr): Reader | null {
  const { hir } = cx;
  const { ty, span } = expr;
  if (expr.kind === "local") return () => hir.expr("local", { local: expr.local }, ty, span);
  if (expr.kind === "global") return () => hir.expr("global", { def: expr.def }, ty, span);
  if (expr.kind === "narrow") {
    const value = placeReader(cx, expr.value);
    return value && (() => hir.narrow(expr.how, expr.proof, value(), ty, span));
  }
  if (expr.kind === "coerce" && expr.how === "newtype-unwrap") {
    const value = placeReader(cx, expr.value);
    return value && (() => hir.coerce(expr.how, value(), ty));
  }
  if (expr.kind === "field") {
    const object = placeReader(cx, expr.object);
    return object && (() => hir.expr("field", { object: object(), name: expr.name }, ty, span));
  }
  if (expr.kind === "tupleField") {
    const object = placeReader(cx, expr.object);
    return object && (() => hir.expr("tupleField", { object: object(), index: expr.index }, ty, span));
  }
  if (expr.kind === "index") {
    const object = placeReader(cx, expr.object);
    const index = object && selectorReader(cx, expr.index);
    return object && index && (() => hir.expr("index", { object: object(), index: index() }, ty, span));
  }
  if (expr.kind === "keyedField") {
    const object = placeReader(cx, expr.object);
    const key = object && selectorReader(cx, expr.key);
    return object && key && (() => hir.expr("keyedField", { object: object(), key: key() }, ty, span));
  }
  return null;
}

/** An index or a key: a constant is written again, and anything else is evaluated once. */
function selectorReader(cx: FnContext, expr: HirExpr): Reader {
  const { ty, span } = expr;
  if (expr.kind === "literal") return () => cx.hir.literal(expr.value, ty, span);
  if (expr.kind === "enumLit") return () => cx.hir.expr("enumLit", { def: expr.def, variant: expr.variant }, ty, span);
  if (expr.kind === "local" && isFixedBinding(cx, expr)) return () => cx.hir.localRef(expr.local, span);
  const local = cx.temp(expr, "at");
  return () => cx.hir.localRef(local, span);
}

/** Whether evaluating the expression can assign, or run code that the expression does not show. */
export function runsCode(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return false;
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node)) return true;
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) return true;
  }
  if (ts.isPostfixUnaryExpression(node)) return true;
  if (ts.isPrefixUnaryExpression(node) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  return ts.forEachChild(node, (child) => runsCode(child) || undefined) === true;
}
