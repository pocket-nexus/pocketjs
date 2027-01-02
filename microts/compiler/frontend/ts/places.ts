// Targets of writes.
//
// A path to a target names one object: where an expression chooses between objects, the
// write would need a name for the one that was chosen.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { isPlaceExpr } from "../../hir/visit.ts";
import { unreachable } from "../../support/assert.ts";
import { constructionField } from "./classes.ts";
import type { FnContext } from "./context.ts";
import { callAccessor, isStaticAccessor } from "./calls.ts";
import { coerceTo } from "./coerce.ts";
import { synth } from "./dispatch.ts";
import type { AccessorEntity } from "./entities.ts";
import { accessedName, atSequence, intrinsic, isNamedAccess, isSequenceType, type NamedAccess, skipParens } from "./exprs-kit.ts";
import { lowerSelector } from "./exprs-members.ts";
import { elementOf, fieldOf } from "./members.ts";
import { resolve, variableRef } from "./resolve.ts";

/**
 * The place an expression names, as the target of a write: the declared type of the
 * variable or property and no flow narrowing of the target itself. Null, and a report,
 * for an expression that is no place. An accessor of a class is no place: `assignTo`
 * calls its setter. Runs inside `cx.sequence`: an object that has no name gets one.
 */
export function lowerPlace(cx: FnContext, node: ts.Expression): HirExpr | null {
  const inner = skipTargetWrappers(node);
  const place = placeOf(cx, inner);
  if (place === null) {
    cx.unsupported(inner, "an assignment to this expression", "assign to a variable, a property or an element");
    return null;
  }
  return place.ty === cx.types.error && place.kind === "error" ? null : place;
}

function placeOf(cx: FnContext, node: ts.Expression): HirExpr | null {
  if (ts.isIdentifier(node)) {
    const to = resolve(cx, node);
    if (to.kind === "rejected") return cx.poisoned(node);
    return to.kind === "local" || to.kind === "global" ? variableRef(cx, to, node) : null;
  }
  if (isNamedAccess(node)) {
    const field = constructionField(cx, node);
    if (field !== null) return field;
    const to = resolve(cx, node);
    if (to.kind === "local" || to.kind === "global") return variableRef(cx, to, node);
    if (to.kind === "rejected") return cx.poisoned(node);
    if (to.kind !== "property") return null;
    return fieldOf(cx, lowerObjectPlace(cx, node.expression), accessedName(node), node);
  }
  if (!ts.isElementAccessExpression(node)) return null;
  const object = lowerObjectPlace(cx, node.expression);
  const selector = lowerSelector(cx, object, node);
  switch (selector.kind) {
    case "index":
      return elementOf(cx, object, selector.index, node, "write");
    case "name":
      return fieldOf(cx, object, selector.name, node);
    case "key":
      return cx.hir.keyedField(object, selector.key, cx.span(node));
    case "literals":
      cx.error("MT2002", node, "the key selects one of several properties, which have different types", { help: "compare the key and name the property" });
      return cx.poisoned(node);
    case "error":
      return selector.expr;
    default:
      return unreachable(selector, "selector");
  }
}

/** `(x)`, `x!` and `x as T` name the place `x`. */
export function skipTargetWrappers(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner) || ts.isNonNullExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner)) inner = inner.expression;
  return inner;
}

/**
 * The object whose contents a write changes: the left side of `.x = …`, or the array of
 * `push`. Runs inside `cx.sequence`.
 */
export function lowerObjectPlace(cx: FnContext, node: ts.Expression): HirExpr {
  return asObjectPlace(cx, synth(cx, node), node);
}

/** The same for an object that is already lowered. A new object gets a name; nothing else can see it. */
export function asObjectPlace(cx: FnContext, value: HirExpr, at: ts.Node): HirExpr {
  const object = atSequence(cx, value);
  if (object.ty === cx.types.error || isPlaceExpr(object)) return object;
  if (choosesObject(object)) {
    cx.error("MT7031", at, `the object that changes here is chosen by ${ts.isExpression(at) ? skipParens(at).getText() : "an expression"}, so the write has more than one target`, {
      help: "write each case in a branch of its own, with `if`",
    });
    return cx.poisoned(at);
  }
  return cx.hir.localRef(cx.temp(object, "target"), object.span);
}

/** Whether the value is one of several objects, of which at least one has another name. */
function choosesObject(expr: HirExpr): boolean {
  const named = (part: HirExpr): boolean => isPlaceExpr(part) || choosesObject(part);
  if (expr.kind === "cond") return named(expr.then) || named(expr.else);
  if (expr.kind === "logical") return named(expr.left) || named(expr.right);
  return (expr.kind === "coerce" || expr.kind === "narrow" || expr.kind === "seq") && choosesObject(expr.value);
}

/** The accessor a target names. Null for every other target; nothing is lowered. */
export function accessorOf(cx: FnContext, node: ts.Expression): { readonly accessor: AccessorEntity; readonly node: NamedAccess } | null {
  const inner = skipTargetWrappers(node);
  if (!isNamedAccess(inner)) return null;
  const to = resolve(cx, inner);
  return to.kind === "accessor" ? { accessor: to.accessor, node: inner } : null;
}

/** Whether the target is the `length` of an array. */
export function isLengthOfArray(cx: FnContext, node: ts.Expression): node is NamedAccess {
  if (!isNamedAccess(node) || accessedName(node) !== "length") return false;
  const { checker } = cx;
  return isSequenceType(checker, checker.getNonNullableType(cx.tsType(node.expression)));
}

export function rejectLength(cx: FnContext, node: NamedAccess): HirExpr {
  return cx.unsupported(node, "an assignment to `length`", `call \`truncate(${node.expression.getText()}, length)\` of the standard library`);
}

/** `xs.length = 0` empties the array, and another length has a function of its own. */
export function assignLength(cx: FnContext, node: NamedAccess, value: HirExpr): HirExpr {
  const isZero = value.kind === "literal" && value.value.kind === "int" && value.value.value === 0n;
  if (value.ty === cx.types.error) return value;
  if (!isZero) return rejectLength(cx, node);
  return cx.sequence(cx.span(node), () => {
    const place = lowerObjectPlace(cx, node.expression);
    return place.ty === cx.types.error ? place : intrinsic(cx, "arr.clear", [place], cx.types.unit, cx.span(node));
  });
}

/**
 * The expression that stores `value`, which is already lowered, in the target `node`. Used
 * by destructuring assignments and by `for (x of xs)`, and for the plain `=`.
 */
export function assignTo(cx: FnContext, node: ts.Expression, value: HirExpr, at: ts.Node): HirExpr {
  const inner = skipTargetWrappers(node);
  if (isLengthOfArray(cx, inner)) return assignLength(cx, inner, value);
  const property = accessorOf(cx, inner);
  const span = cx.span(at);
  return cx.sequence(span, () => {
    if (property !== null) {
      const object = isStaticAccessor(property.accessor) ? null : synth(cx, property.node.expression);
      return callAccessor(cx, property.accessor, property.node, { set: value }, object);
    }
    const place = lowerPlace(cx, inner);
    return place === null ? cx.poisoned(node) : cx.hir.assign(place, "set", coerceTo(cx, value, place.ty, at), span);
  });
}
