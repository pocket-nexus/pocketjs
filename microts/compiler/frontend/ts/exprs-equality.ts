// `===` and `!==`.
//
// JavaScript compares objects by their identity, which a value does not have here. Every
// other comparison is one of two values of one type, or a test for an absent value.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import { ABSENCES, withAbsences } from "../../types/absence.ts";
import { type AbsenceTest, canBe, chain, mapPresent, retested } from "./absence.ts";
import { retype } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr } from "./dispatch.ts";
import { lowerTypeTest, tested } from "./exprs-typeof.ts";
import { lowerWide } from "./exprs.ts";
import { isInert, isNumberType, isOption, isTextType, negate, presentType, queryOf, skipParens, toText } from "./exprs-kit.ts";
import { besideLiterals, isOpenNumber, openType, reportMismatch, toNumber, widerOf } from "./numeric.ts";
import { isSettled } from "./reread.ts";
import { besideIntegers } from "./rounding.ts";
import { resolve } from "./resolve.ts";
import { enumOf, literalsOf } from "./types-literal.ts";

export function lowerEquality(cx: FnContext, node: ts.BinaryExpression): HirExpr {
  const { kind } = node.operatorToken;
  const isEqual = kind === ts.SyntaxKind.EqualsEqualsToken || kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
  // `==` takes `undefined` and `null` for equal.
  const isLoose = kind === ts.SyntaxKind.EqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsToken;
  const testOf = (side: ts.Expression): AbsenceTest | null => {
    const absent = isUndefined(cx, side) ? "undefined" : skipParens(side).kind === ts.SyntaxKind.NullKeyword ? "null" : null;
    return absent !== null && isLoose ? "either" : absent;
  };
  const [left, right] = [testOf(node.left), testOf(node.right)];
  const equal = right !== null ? absence(cx, node.left, right, node) : left !== null ? absence(cx, node.right, left, node) : (lowerTypeTest(cx, node) ?? sameValue(cx, node, isLoose));
  if (equal.ty === cx.types.error || isEqual) return equal;
  return equal.kind === "binary" && equal.op === "eq" ? cx.hir.binary("ne", equal.left, equal.right, equal.span) : negate(cx, equal);
}

function isUndefined(cx: FnContext, node: ts.Expression): boolean {
  const inner = skipParens(node);
  return (ts.isIdentifier(inner) && resolve(cx, inner).kind === "undefined") || (ts.isVoidExpression(inner) && ts.isNumericLiteral(inner.expression));
}

/** `x === undefined`, `x === null` and `x == null`. */
function absence(cx: FnContext, operand: ts.Expression, test: AbsenceTest, node: ts.BinaryExpression): HirExpr {
  const value = retested(cx, lowerWide(cx, operand));
  return value.ty === cx.types.error ? value : tested(cx, value, test, cx.span(node));
}

function sameValue(cx: FnContext, node: ts.BinaryExpression, isLoose: boolean): HirExpr {
  const { types, hir, program } = cx;
  const [first, second] = compared(cx, node.left, node.right);
  const [a = first, b = second] = besideIntegers(cx, besideLiterals(cx, first, second));
  if (a.ty === types.error) return a;
  if (b.ty === types.error) return b;
  const nothing = withNothing(cx, a, b, isLoose, cx.span(node));
  if (nothing !== null) return nothing;
  const pair = unified(cx, a, b, isLoose);
  if (pair === "numbers") {
    const name = (value: HirExpr): string => program.typeText(presentType(cx, value.ty));
    return reportMismatch(cx, node, `the operands of \`${node.operatorToken.getText()}\` are ${name(a)} and ${name(b)}`, widerOf(cx, presentType(cx, a.ty), presentType(cx, b.ty)));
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

/** The comparison with a value whose type is `undefined` or `null`: a test of the other operand. Null for any other operands. */
function withNothing(cx: FnContext, a: HirExpr, b: HirExpr, isLoose: boolean, span: Span): HirExpr | null {
  const { types } = cx;
  const testOf = ({ ty }: HirExpr): AbsenceTest | null => {
    const absent = ty === types.unit ? "undefined" : ty === types.null ? "null" : null;
    return absent !== null && isLoose ? "either" : absent;
  };
  const [first, second] = [testOf(a), testOf(b)];
  const test = second ?? first;
  if (test === null) return null;
  return cx.sequence(span, () => {
    const held = isInert(a) && (isInert(b) || isSettled(cx, a)) ? a : cx.hir.localRef(cx.temp(a, "compared"), a.span);
    const other = isInert(b) ? b : cx.hir.localRef(cx.temp(b, "compared"), b.span);
    return tested(cx, second === null ? other : held, test, span);
  });
}

/** Reports that an operation would compare objects by their identity. */
export function identity(cx: FnContext, at: ts.Node, ty: TyId, operation: string): HirExpr {
  const isFunction = cx.types.get(presentType(cx, ty)).kind === "fn";
  cx.error("MT2040", at, `${operation} compares values of type ${cx.program.typeText(ty)} by their identity`, {
    help: isFunction ? "keep a value that says which function it is, such as a string, and compare that" : "compare a property that identifies the object, or use `equals(a, b)` of the standard library",
  });
  return cx.poisoned(at);
}

/** Both operands at their declared types; a literal takes the type of the other operand. */
function compared(cx: FnContext, left: ts.Expression, right: ts.Expression): readonly [HirExpr, HirExpr] {
  const isOpen = (node: ts.Expression): boolean => isOpenNumber(node) || ts.isStringLiteralLike(skipParens(node));
  const valueOf = (other: HirExpr): TyId | null => {
    if (other.ty === cx.types.error) return null;
    return isNumberType(cx, other.ty) ? other.ty : unwrapped(cx, presentType(cx, other.ty));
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

/**
 * The operands at one type. Null when they have none, "numbers" for two number types. `==`
 * takes the absent values for one another, so both are `undefined` in what it compares.
 */
function unified(cx: FnContext, a: HirExpr, b: HirExpr, isLoose: boolean): readonly [HirExpr, HirExpr] | "numbers" | null {
  const { types, hir } = cx;
  const absences = ABSENCES.filter((absent) => canBe(cx, a.ty, absent) || canBe(cx, b.ty, absent));
  const isMerged = isLoose && absences.length > 1;
  if (a.ty === b.ty && !isMerged) return [a, b];
  const plainA = presentType(cx, a.ty);
  const plainB = presentType(cx, b.ty);
  const common = plainA === plainB ? plainA : commonValue(cx, plainA, plainB);
  if (common === null || common === "numbers") {
    const literal = retype(cx, b, a.ty) ?? null;
    if (literal !== null) return [a, literal];
    const other = retype(cx, a, b.ty);
    return other !== null ? [other, b] : common;
  }
  const whole = withAbsences(types, common, isMerged ? ["undefined"] : absences);
  const at = (value: HirExpr): HirExpr | null => {
    if (isMerged && isOption(cx, value.ty)) return chain(cx, value, (present) => asValue(cx, present, common) ?? present, value.span);
    const plain = isOption(cx, value.ty) ? null : asValue(cx, value, common);
    if (plain !== null) return whole === common ? plain : hir.coerce("some", plain, whole);
    return isOption(cx, value.ty) ? mapPresent(cx, value, whole, (present) => asValue(cx, present, common) ?? present) : null;
  };
  const left = at(a);
  const right = at(b);
  return left === null || right === null ? null : [left, right];
}

/** The type in which values of two types are compared. */
function commonValue(cx: FnContext, a: TyId, b: TyId): TyId | "numbers" | null {
  const { types } = cx;
  const [first, second] = [literalsOf(types, unwrapped(cx, a)), literalsOf(types, unwrapped(cx, b))];
  if (first !== null && second !== null) return enumOf(types, [...first, ...second]);
  if (isTextType(cx, a) && isTextType(cx, b)) return types.str;
  const [left, right] = [numberOf(cx, a), numberOf(cx, b)];
  return left === null || right === null ? null : left === right ? left : "numbers";
}

/** The type below the newtypes over it. */
function unwrapped(cx: FnContext, ty: TyId): TyId {
  const found = cx.types.get(ty);
  return found.kind === "newtype" ? unwrapped(cx, cx.types.newtype(found.def).base) : ty;
}

/** The number type `toNumber` gives a value of the type. */
function numberOf(cx: FnContext, ty: TyId): TyId | null {
  const { types } = cx;
  const found = types.get(ty);
  if (isNumberType(cx, ty)) return ty;
  if (found.kind === "newtype") return numberOf(cx, types.newtype(found.def).base);
  const variants = found.kind === "enum" ? types.enumDef(found.def).variants : null;
  if (variants === null || !variants.every((variant) => typeof variant === "number")) return null;
  return variants.every((variant) => Number.isInteger(variant)) ? types.i32 : types.f64;
}

function asValue(cx: FnContext, value: HirExpr, common: TyId): HirExpr | null {
  const { types, hir } = cx;
  if (value.ty === common) return value;
  if (common === types.str) return toText(cx, value);
  if (literalsOf(types, common) !== null) {
    const ty = types.get(value.ty);
    return ty.kind === "newtype" ? asValue(cx, hir.coerce("newtype-unwrap", value, types.newtype(ty.def).base), common) : hir.coerce("enum-widen", value, common);
  }
  const number = toNumber(cx, value);
  return number !== null && number.ty === common ? number : null;
}
