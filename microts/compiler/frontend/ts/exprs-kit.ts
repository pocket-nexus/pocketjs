// Small questions and constructors the files for expressions share.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import { TypeQuery } from "../../hir/verify-types.ts";
import type { TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import { skipWrappers } from "../../syntax/ts-util.ts";
import { presentPart } from "../../types/absence.ts";
import { isNumeric, type Ty } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";

export function skipParens(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/** `a.b`, and `a["b"]`, which names the same property. A quoted position, as in `t["0"]`, selects an element. */
export type NamedAccess = ts.PropertyAccessExpression | (ts.ElementAccessExpression & { readonly argumentExpression: ts.StringLiteralLike });

export function isNamedAccess(node: ts.Node): node is NamedAccess {
  if (ts.isPropertyAccessExpression(node)) return true;
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && !isPosition(node.argumentExpression.text);
}

export function accessedName(node: NamedAccess): string {
  return ts.isPropertyAccessExpression(node) ? node.name.text : node.argumentExpression.text;
}

/** Whether a key is a number in text form. */
export function isPosition(key: string): boolean {
  return key.trim() !== "" && Number.isFinite(Number(key));
}

export function isError(cx: FnContext, expr: HirExpr): boolean {
  return expr.ty === cx.types.error;
}

export function kindOf(cx: FnContext, ty: TyId): Ty["kind"] {
  return cx.types.get(ty).kind;
}

/** The type of an optional value without `undefined` and `null`, and any other type itself. */
export function presentType(cx: FnContext, ty: TyId): TyId {
  return isOption(cx, ty) ? presentPart(cx.types, ty) : ty;
}

export function isOption(cx: FnContext, ty: TyId): boolean {
  return kindOf(cx, ty) === "option";
}

export function isNumberType(cx: FnContext, ty: TyId): boolean {
  return isNumeric(cx.types.get(ty));
}

export function queryOf(cx: FnContext): TypeQuery {
  return new TypeQuery(cx.types);
}

export function intrinsic(cx: FnContext, op: IntrinsicId, args: readonly HirExpr[], ty: TyId, span: Span): HirExpr {
  return cx.hir.expr("intrinsic", { op, typeArgs: [], args }, ty, span);
}

/** A string, also one of a closed set and one with a capacity, as a plain `string`. */
export function toText(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  const ty = types.get(value.ty);
  if (ty.kind === "newtype" && isTextType(cx, value.ty)) return toText(cx, hir.coerce("newtype-unwrap", value, types.newtype(ty.def).base));
  if (ty.kind === "enum" && types.enumDef(ty.def).variants.every((variant) => typeof variant === "string")) return hir.coerce("enum-to-str", value, types.str);
  if (ty.kind === "cap" && ty.inner === types.str) return hir.coerce("cap-to-plain", value, types.str);
  return value;
}

/** An array or a tuple, or a newtype over one, whose type is the intersection of it with the marker. */
export function isSequenceType(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isArrayType(type) || checker.isTupleType(type) || (type.isIntersection() && type.types.some((part) => isSequenceType(checker, part)));
}

/**
 * A newtype over an array or a tuple has the members of its base: the same object at the type
 * of the base. Any other value is given as it is.
 */
export function atSequence(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  const ty = types.get(value.ty);
  if (ty.kind !== "newtype") return value;
  const { base } = types.newtype(ty.def);
  const inner = atSequence(cx, hir.coerce("newtype-unwrap", value, base));
  return types.elementType(inner.ty) !== undefined || types.get(inner.ty).kind === "tuple" ? inner : value;
}

export function isTextType(cx: FnContext, ty: TyId): boolean {
  const { types } = cx;
  const found = types.get(ty);
  if (found.kind === "newtype") return isTextType(cx, types.newtype(found.def).base);
  if (found.kind === "enum") return types.enumDef(found.def).variants.every((variant) => typeof variant === "string");
  return found.kind === "str" || (found.kind === "cap" && found.inner === types.str);
}

/** Whether evaluating the expression does nothing but yield its value. */
export function isInert(expr: HirExpr): boolean {
  const { kind } = expr;
  if (kind === "field" || kind === "tupleField") return isInert(expr.object);
  if (kind === "narrow" || kind === "coerce") return isInert(expr.value);
  return kind === "literal" || kind === "enumLit" || kind === "local" || kind === "global" || kind === "fnRef" || kind === "lambda";
}

/** Evaluates the expression and drops its value. */
export function drop(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  if (value.ty === types.unit || value.ty === types.error) return value;
  const unit = hir.unitLit(value.span);
  if (isInert(value)) return unit;
  return hir.expr("seq", { stmts: [hir.exprStmt(value)], value: unit }, types.unit, value.span);
}


export function negate(cx: FnContext, value: HirExpr): HirExpr {
  if (value.ty === cx.types.error) return value;
  return value.kind === "unary" && value.op === "not" ? value.operand : cx.hir.unary("not", value, value.span);
}


/** Whether the syntax creates a new object or function where it stands. */
export function isAggregateSyntax(node: ts.Expression): boolean {
  const inner = skipWrappers(node);
  return ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner);
}

export function isFunctionSyntax(node: ts.Expression): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}
