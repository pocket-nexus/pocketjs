// `&&`, `||`, `??` and `?:` as values.
//
// Between two booleans `&&` and `||` are the operators of HIR. With operands of other types
// they yield one of the operands, and become a `cond` that tests the left one.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { skipWrappers } from "../../syntax/ts-util.ts";
import { ABSENCES, absencesOf, presentPart, withAbsences } from "../../types/absence.ts";
import type { Absence } from "../../types/ty.ts";
import { absentLiteral, absentValue, liftedOpen, retested, testAbsence, withoutAbsences } from "./absence.ts";
import { joinTypes } from "./coerce-join.ts";
import { coerceTo, commonType, converts } from "./coerce.ts";
import { lowerCondition, readTwice, truthiness } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr } from "./dispatch.ts";
import { lowerWide } from "./exprs.ts";
import { drop, isAggregateSyntax, isError, isInert, isOption, kindOf, presentType } from "./exprs-kit.ts";
import { hintFrom, isOpenNumber, openType } from "./numeric.ts";

export function lowerLogical(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  const { kind } = node.operatorToken;
  const span = cx.span(node);
  if (kind === ts.SyntaxKind.QuestionQuestionToken) return lowerCoalesce(cx, node, expected);
  const isOr = kind === ts.SyntaxKind.BarBarToken;
  if (expected === types.unit) {
    // `ready && start()`: the operands are a test and what depends on it.
    const cond = lowerCondition(cx, node.left);
    const right = drop(cx, lowerExpr(cx, node.right, types.unit));
    if (isError(cx, cond) || isError(cx, right)) return isError(cx, cond) ? cond : right;
    const nothing = hir.unitLit(span);
    return hir.expr("cond", { cond, then: isOr ? nothing : right, else: isOr ? right : nothing }, types.unit, span);
  }
  if (isBoolean(cx.tsType(node.left)) && isBoolean(cx.tsType(node.right))) return lowerCondition(cx, node);

  const left = lowerWide(cx, node.left);
  const right = lowerExpr(cx, node.right, expected ?? hintFrom(cx, left.ty, node.right));
  if (isError(cx, left) || isError(cx, right)) return isError(cx, left) ? left : right;
  return readTwice(cx, left, (read) => {
    const cond = truthiness(cx, read(), node.left);
    if (isError(cx, cond)) return cond;
    const kept = isOr ? truthyPart(cx, read()) : falsyPart(cx, read());
    const ty = expected ?? joinTypes(cx, [kept, right], node) ?? cx.lowerType(cx.tsType(node), node);
    // `flag && object` has a type without a representation, which the type lowering reports.
    if (ty === types.error) return cx.poisoned(node);
    const [a, b] = [coerceTo(cx, kept, ty, node.left), coerceTo(cx, right, ty, node.right)];
    if (isError(cx, a) || isError(cx, b)) return isError(cx, a) ? a : b;
    return hir.expr("cond", { cond, then: isOr ? a : b, else: isOr ? b : a }, ty, span);
  });
}

function isBoolean(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.BooleanLike) !== 0 || (type.isUnion() && type.types.every(isBoolean));
}

/** What `value` is when it counts as true. */
function truthyPart(cx: FnContext, value: HirExpr): HirExpr {
  if (kindOf(cx, presentType(cx, value.ty)) === "bool") return cx.hir.bool(true, value.span);
  return withoutAbsences(cx, value, ABSENCES, "flow");
}

/** What `value` is when it counts as false: an object can only be absent, and a boolean is `false`. */
function falsyPart(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  const present = types.get(presentType(cx, value.ty));
  const isAggregate = present.kind === "object" || present.kind === "union" || present.kind === "array" || present.kind === "fixed" || present.kind === "tuple" || present.kind === "fn";
  if (isAggregate && isInert(value)) return absentPart(cx, value);
  return present.kind === "bool" && !isOption(cx, value.ty) ? hir.bool(false, value.span) : value;
}

/** What an inert value is when it is absent. The part a value that is never absent has here is not evaluated. */
function absentPart(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  const { span } = value;
  const absences = absencesOf(types, value.ty);
  const at = (absent: Absence, ty: TyId): HirExpr => absentValue(cx, absent, ty, span);
  if (!absences.includes("null")) return hir.unitLit(span);
  if (absences.length === 1) return at("null", types.null);
  const both = withAbsences(types, types.never, absences);
  return hir.expr("cond", { cond: testAbsence(cx, value, "null", span), then: at("null", both), else: at("undefined", both) }, both, span);
}

// ------------------------------------------------------------------------------------
// `??`
// ------------------------------------------------------------------------------------

function lowerCoalesce(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(node);
  const found = retested(cx, lowerWide(cx, node.left));
  if (isError(cx, found)) {
    const right = lowerExpr(cx, node.right, expected);
    return isError(cx, right) ? right : found;
  }
  if (found.ty !== types.never && presentPart(types, found.ty) === types.never) {
    // The left side is absent whatever it evaluates to.
    const right = lowerExpr(cx, node.right, expected);
    return isInert(found) || isError(cx, right) ? right : hir.expr("seq", { stmts: [hir.exprStmt(found)], value: right }, right.ty, span);
  }
  const left = liftedOpen(cx, found);
  const inner = presentType(cx, left.ty);
  // The type says that the left side is always present; the right side never runs.
  if (!isOption(cx, left.ty)) return lowerUnused(cx, node.right, inner) ?? left;
  if (expected === types.unit) {
    const right = drop(cx, lowerExpr(cx, node.right, types.unit));
    return isError(cx, right) ? right : hir.expr("cond", { cond: hir.unary("isSome", left, span), then: hir.unitLit(span), else: right }, types.unit, span);
  }
  const wanted = expected !== null && converts(cx, inner, presentType(cx, expected)) ? expected : inner;
  // The value of a choice is not tested, and a position of type `boolean` tests it.
  const right = lowerExpr(cx, node.right, wanted === inner && expected !== wanted && kindOf(cx, inner) === "bool" ? null : wanted);
  if (isError(cx, right)) return right;
  // `x ?? undefined` is `x`, where that is not `null`.
  const nothing = absentLiteral(cx, right);
  const own = absencesOf(types, left.ty);
  if (nothing !== null && own.length === 1 && own[0] === nothing) return left;

  const joined = presentPart(types, right.ty) === inner || presentPart(types, right.ty) === types.never ? inner : joinedWith(cx, left, right, wanted, node);
  if (joined === null) return cx.poisoned(node);
  const a = coerceTo(cx, left, withAbsences(types, joined, own), node.left);
  const b = coerceTo(cx, right, withAbsences(types, joined, absencesOf(types, right.ty)), node.right);
  if (isError(cx, a) || isError(cx, b)) return isError(cx, a) ? a : b;
  return hir.expr("logical", { op: "coalesce", left: a, right: b }, b.ty, span);
}

/** Lowers an operand that never runs for its diagnostics. Returns the error when there is one. */
export function lowerUnused(cx: FnContext, node: ts.Expression, expected: TyId): HirExpr | null {
  const { value } = cx.collect(() => lowerExpr(cx, node, kindOf(cx, expected) === "bool" ? null : expected));
  return isError(cx, value) ? value : null;
}

function joinedWith(cx: FnContext, left: HirExpr, right: HirExpr, wanted: TyId, node: ts.BinaryExpression): TyId | null {
  const target = presentType(cx, wanted);
  // The position has a type for both sides.
  if (converts(cx, presentType(cx, left.ty), target) && converts(cx, presentType(cx, right.ty), target)) return target;
  const ty = commonType(cx, [left, right], node);
  return ty === null || ty === cx.types.error ? null : presentType(cx, ty);
}

// ------------------------------------------------------------------------------------
// `?:`
// ------------------------------------------------------------------------------------

export function lowerConditional(cx: FnContext, node: ts.ConditionalExpression, expected: TyId | null): HirExpr {
  const { types } = cx;
  const cond = lowerCondition(cx, node.condition);
  const wanted = expected ?? typeOfChoice(cx, node) ?? openType(cx, [node.whenTrue, node.whenFalse]);
  const isLate = wanted === null && isUndetermined(node.whenTrue) && !isUndetermined(node.whenFalse);
  const second = isLate ? lowerExpr(cx, node.whenFalse, null) : null;
  // Two literals of objects or arrays are joined part by part: neither gives the other its type.
  const hint = (other: HirExpr, at: ts.Expression): TyId | null => {
    const isPair = isAggregateSyntax(node.whenTrue) && isAggregateSyntax(node.whenFalse);
    return isPair && !isUndetermined(at) ? null : hintFrom(cx, other.ty, at);
  };
  const then = lowerExpr(cx, node.whenTrue, wanted ?? (second === null ? null : hint(second, node.whenTrue)));
  const otherwise = second ?? lowerExpr(cx, node.whenFalse, wanted ?? hint(then, node.whenFalse));
  const failed = [cond, then, otherwise].find((part) => isError(cx, part));
  if (failed !== undefined) return failed;
  const ty = wanted ?? commonType(cx, [then, otherwise], node);
  if (ty === null || ty === types.error) return cx.poisoned(node);
  const a = coerceTo(cx, then, ty, node.whenTrue);
  const b = coerceTo(cx, otherwise, ty, node.whenFalse);
  if (isError(cx, a) || isError(cx, b)) return isError(cx, a) ? a : b;
  return cx.hir.expr("cond", { cond, then: a, else: b }, ty, cx.span(node));
}

/** Whether the syntax leaves a part of its type open: a number, or the elements of an empty array. */
function isUndetermined(node: ts.Expression): boolean {
  if (isOpenNumber(node)) return true;
  const inner = skipWrappers(node);
  if (ts.isArrayLiteralExpression(inner)) return inner.elements.length === 0 || inner.elements.some((element) => !isOpenNumber(element) && isUndetermined(element));
  return ts.isObjectLiteralExpression(inner) && inner.properties.some((property) => ts.isPropertyAssignment(property) && !isOpenNumber(property.initializer) && isUndetermined(property.initializer));
}

/**
 * An object or array literal has the type the checker joins both branches to: neither of
 * them says what the other can be. Null when the types of the branches decide.
 */
function typeOfChoice(cx: FnContext, node: ts.ConditionalExpression): TyId | null {
  if (!isAggregateSyntax(node.whenTrue) && !isAggregateSyntax(node.whenFalse)) return null;
  return cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
}
