// `===` and `!==`.
//
// JavaScript compares objects by their identity, which a value does not have here. Every
// other comparison is one of two values of one type, or a test for an absent value.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { retype } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr } from "./dispatch.ts";
import { lowerWide } from "./exprs.ts";
import { chain, drop, isInert, isNumberType, isOption, isTextType, negate, presentType, queryOf, skipParens, toText } from "./exprs-kit.ts";
import { isOpenNumber, openType, reportMismatch, toNumber } from "./numeric.ts";
import { besideIntegers } from "./rounding.ts";
import { resolve } from "./resolve.ts";
import { enumOf, literalsOf } from "./types-literal.ts";

export function lowerEquality(cx: FnContext, node: ts.BinaryExpression): HirExpr {
  const { kind } = node.operatorToken;
  const isEqual = kind === ts.SyntaxKind.EqualsEqualsToken || kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
  // `x == null` is also true for `undefined`, the one absent value there is.
  const isLoose = kind === ts.SyntaxKind.EqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsToken;
  const isAbsent = (side: ts.Expression): boolean => isUndefined(cx, side) || (isLoose && skipParens(side).kind === ts.SyntaxKind.NullKeyword);
  const equal = isAbsent(node.right) ? absence(cx, node.left, node) : isAbsent(node.left) ? absence(cx, node.right, node) : sameValue(cx, node);
  if (equal.ty === cx.types.error || isEqual) return equal;
  return equal.kind === "binary" && equal.op === "eq" ? cx.hir.binary("ne", equal.left, equal.right, equal.span) : negate(cx, equal);
}

function isUndefined(cx: FnContext, node: ts.Expression): boolean {
  const inner = skipParens(node);
  return (ts.isIdentifier(inner) && resolve(cx, inner).kind === "undefined") || (ts.isVoidExpression(inner) && ts.isNumericLiteral(inner.expression));
}

/** `x === undefined`. */
function absence(cx: FnContext, operand: ts.Expression, node: ts.BinaryExpression): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(node);
  const value = lowerWide(cx, operand);
  if (value.ty === types.error) return value;
  if (isOption(cx, value.ty)) return hir.unary("not", hir.unary("isSome", value, span), span);
  if (types.get(value.ty).kind === "param") {
    return cx.unsupported(node, `a comparison of a value of type ${cx.program.typeText(value.ty)} with \`undefined\``, "declare the parameter as `T | undefined`");
  }
  // The type says that the value is present, or that it never is.
  const result = hir.bool(value.ty === types.unit, span);
  return isInert(value) ? result : hir.expr("seq", { stmts: [hir.exprStmt(drop(cx, value))], value: result }, types.bool, span);
}

function sameValue(cx: FnContext, node: ts.BinaryExpression): HirExpr {
  const { types, hir, program } = cx;
  const isNull = (side: ts.Expression): boolean => skipParens(side).kind === ts.SyntaxKind.NullKeyword;
  if (isNull(node.left) || isNull(node.right)) {
    // An operand whose type holds `null` was reported where it was declared.
    const value = lowerWide(cx, isNull(node.right) ? node.left : node.right);
    return value.ty === types.error ? value : cx.unsupported(node, "a comparison with `null`", "compare with `undefined`");
  }
  const [first, second] = compared(cx, node.left, node.right);
  const [a = first, b = second] = besideIntegers(cx, [first, second]);
  if (a.ty === types.error) return a;
  if (b.ty === types.error) return b;
  const pair = unified(cx, a, b);
  if (pair === "numbers") {
    const name = (value: HirExpr): string => program.typeText(presentType(cx, value.ty));
    return reportMismatch(cx, node, `the operands of \`${node.operatorToken.getText()}\` are ${name(a)} and ${name(b)}`, presentType(cx, a.ty));
  }
  if (pair !== null && queryOf(cx).isComparable(pair[0].ty)) return hir.binary("eq", pair[0], pair[1], cx.span(node));
  const param = [a, b].find((side) => types.get(side.ty).kind === "param");
  if (param !== undefined && a.ty !== b.ty) {
    const other = param === a ? b : a;
    return cx.unsupported(node, `a comparison of a value of type ${program.typeText(param.ty)} with one of type ${program.typeText(other.ty)}`, "declare the parameter with the type of its constraint");
  }
  const shown = queryOf(cx).isComparable(a.ty) ? b : a;
  return identity(cx, node, shown.ty, `\`${node.operatorToken.getText()}\``);
}

/** Reports that an operation would compare objects by their identity. */
export function identity(cx: FnContext, at: ts.Node, ty: TyId, operation: string): HirExpr {
  cx.error("MT2040", at, `${operation} compares values of type ${cx.program.typeText(ty)} by their identity`, {
    help: "compare a property that identifies the object, or use `equals(a, b)` of the standard library",
  });
  return cx.poisoned(at);
}

/** Both operands at their declared types; a literal takes the type of the other operand. */
function compared(cx: FnContext, left: ts.Expression, right: ts.Expression): readonly [HirExpr, HirExpr] {
  const isOpen = (node: ts.Expression): boolean => isOpenNumber(node) || ts.isStringLiteralLike(skipParens(node));
  const valueOf = (other: HirExpr): TyId | null => {
    if (other.ty === cx.types.error) return null;
    return isNumberType(cx, other.ty) ? other.ty : presentType(cx, other.ty);
  };
  if (isOpen(left) && !isOpen(right)) {
    const second = lowerWide(cx, right);
    return [lowerExpr(cx, left, valueOf(second)), second];
  }
  const open = openType(cx, [left, right]);
  if (open !== null) return [lowerExpr(cx, left, open), lowerExpr(cx, right, open)];
  const first = lowerWide(cx, left);
  return [first, isOpen(right) ? lowerExpr(cx, right, valueOf(first)) : lowerWide(cx, right)];
}

/** The operands at one type. Null when they have none, "numbers" for two number types. */
function unified(cx: FnContext, a: HirExpr, b: HirExpr): readonly [HirExpr, HirExpr] | "numbers" | null {
  const { types, hir } = cx;
  if (a.ty === b.ty) return [a, b];
  const isMaybe = isOption(cx, a.ty) || isOption(cx, b.ty);
  const plainA = presentType(cx, a.ty);
  const plainB = presentType(cx, b.ty);
  const common = plainA === plainB ? plainA : commonValue(cx, plainA, plainB);
  if (common === null || common === "numbers") {
    const literal = retype(cx, b, a.ty) ?? null;
    if (literal !== null) return [a, literal];
    const other = retype(cx, a, b.ty);
    return other !== null ? [other, b] : common;
  }
  const at = (value: HirExpr): HirExpr | null => {
    const ty = types.get(value.ty);
    if (!isMaybe) return asValue(cx, value, common);
    if (ty.kind !== "option") {
      const inner = asValue(cx, value, common);
      return inner === null ? null : hir.coerce("some", inner, types.option(common));
    }
    return ty.inner === common ? value : chain(cx, value, (present) => asValue(cx, present, common) ?? present, value.span);
  };
  const left = at(a);
  const right = at(b);
  return left === null || right === null ? null : [left, right];
}

/** The type in which values of two types are compared. */
function commonValue(cx: FnContext, a: TyId, b: TyId): TyId | "numbers" | null {
  const { types } = cx;
  const [first, second] = [literalsOf(types, a), literalsOf(types, b)];
  if (first !== null && second !== null) return enumOf(types, [...first, ...second]);
  if (isTextType(cx, a) && isTextType(cx, b)) return types.str;
  const [left, right] = [numberOf(cx, a), numberOf(cx, b)];
  return left === null || right === null ? null : left === right ? left : "numbers";
}

/** The number type `toNumber` gives a value of the type. */
function numberOf(cx: FnContext, ty: TyId): TyId | null {
  const { types } = cx;
  const found = types.get(ty);
  if (isNumberType(cx, ty)) return ty;
  if (found.kind === "newtype") return numberOf(cx, types.newtype(found.def).base);
  return found.kind === "enum" && types.enumDef(found.def).variants.every((variant) => typeof variant === "number") ? types.i32 : null;
}

function asValue(cx: FnContext, value: HirExpr, common: TyId): HirExpr | null {
  const { types, hir } = cx;
  if (value.ty === common) return value;
  if (common === types.str) return toText(cx, value);
  if (literalsOf(types, common) !== null) return hir.coerce("enum-widen", value, common);
  const number = toNumber(cx, value);
  return number !== null && number.ty === common ? number : null;
}
