// `as`, `!` and `satisfies`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { findNarrowing } from "../../hir/verify-coerce.ts";
import type { TyId } from "../../support/ids.ts";
import { skipWrappers } from "../../syntax/ts-util.ts";
import { ABSENCES, absencesOf } from "../../types/absence.ts";
import type { FieldDef } from "../../types/defs.ts";
import { isNumeric } from "../../types/ty.ts";
import { canBe, isOpen, withEitherAbsence, withoutAbsences } from "./absence.ts";
import { changesNumber } from "./coerce-join.ts";
import { coerceTo } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { lowerWide } from "./exprs.ts";
import { isAggregateSyntax, isFunctionSyntax, isOption, isPosition, presentType, skipParens } from "./exprs-kit.ts";
import { propertyName } from "./exprs-members.ts";
import { narrowTo } from "./narrow.ts";
import { isOpenNumber } from "./numeric.ts";

/** `x!`: a value that is absent after all is a trap. */
export function lowerNonNull(cx: FnContext, node: ts.NonNullExpression): HirExpr {
  return assertPresent(cx, lowerWide(cx, node.expression), node);
}

export function assertPresent(cx: FnContext, value: HirExpr, node: ts.NonNullExpression): HirExpr {
  const { types } = cx;
  if (!isOption(cx, value.ty)) return value.ty === types.error ? value : narrowTo(cx, value, cx.tsType(node.expression), node);
  const present = withoutAbsences(cx, withEitherAbsence(cx, value), ABSENCES, "assert");
  return types.get(present.ty).kind === "param" ? present : narrowTo(cx, present, cx.tsType(node), node);
}

/** `x as T` and `<T>x`. */
export function lowerAs(cx: FnContext, node: ts.AsExpression | ts.TypeAssertion, expected: TyId | null): HirExpr {
  const { expression, type } = node;
  if (isConst(type)) return lowerConst(cx, node, expected);
  const target = cx.lowerTypeNode(type);
  // `x as never` goes where a value of any type is expected. The value keeps its type, and the
  // position converts it or reports that it cannot.
  if (target === cx.types.never) return lowerExpr(cx, expression, expected);
  const inner = skipWrappers(expression);
  const takesType = isAggregateSyntax(inner) || isFunctionSyntax(inner) || ts.isStringLiteralLike(inner) || isOpenNumber(inner) || ts.isCallExpression(inner);
  const value = takesType ? lowerExpr(cx, expression, target) : synth(cx, expression);
  return assertType(cx, value, target, node);
}

function isConst(type: ts.TypeNode): boolean {
  return ts.isTypeReferenceNode(type) && ts.isConstTypeReference(type);
}

/** The value with the type the checker gives the literal: the strings in it are their own types. */
function lowerConst(cx: FnContext, node: ts.AsExpression | ts.TypeAssertion, expected: TyId | null): HirExpr {
  if (expected !== null) return lowerExpr(cx, node.expression, expected);
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  return decided === null ? synth(cx, node.expression) : check(cx, node.expression, decided);
}

/** The author's word that the value has the type: a conversion where one exists, or a test that traps. */
function assertType(cx: FnContext, value: HirExpr, target: TyId, node: ts.AsExpression | ts.TypeAssertion): HirExpr {
  const { types, hir, program } = cx;
  // The type of the assertion was reported: what the value is then is not known.
  if (target === types.error) return cx.poisoned(node);
  if (value.ty === target || value.ty === types.error) return value;
  const from = types.get(presentType(cx, value.ty));
  const to = types.get(presentType(cx, target));
  if (isNumeric(from) && isNumeric(to) && from !== to) {
    const name = program.typeText(presentType(cx, target));
    cx.error("MT2007", node, `\`as ${name}\` does not convert a value of type ${program.typeText(value.ty)}`, { help: `write \`${name}(${node.expression.getText()})\`` });
    return cx.poisoned(node);
  }
  const ruledOut = absencesOf(types, value.ty).filter((absent) => !canBe(cx, target, absent));
  if (isOption(cx, value.ty) && ruledOut.length > 0 && !isOpen(cx, target)) return assertType(cx, withoutAbsences(cx, value, ruledOut, "assert"), target, node);
  const narrowing = changesNumber(types, value.ty, target) ? null : findNarrowing(types, value.ty, target);
  return narrowing === null ? coerceTo(cx, value, target, node) : hir.narrow(narrowing, "assert", value, target);
}

/** `x satisfies T` has the type of `x`; the type only guides the literals in it. */
export function lowerSatisfies(cx: FnContext, node: ts.SatisfiesExpression, expected: TyId | null): HirExpr {
  const own = expected ?? cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  if (own !== null) return lowerExpr(cx, node.expression, own);
  const type = cx.checker.getTypeFromTypeNode(node.type);
  const isClosed = !hasOpenKeys(type, cx.checker, new Set());
  return lowerExpr(cx, node.expression, isClosed ? cx.lowerTypeNode(node.type) : literalGuide(cx, node.expression, type, node.type));
}

/**
 * The type a literal has when a type with an open set of keys guides it: the properties are those
 * the literal writes, each with the type the keys give it. No value has the open type itself. Null
 * where a part of the literal has to decide its own type. `at` is where the type is written.
 */
function literalGuide(cx: FnContext, node: ts.Expression, type: ts.Type, at: ts.TypeNode): TyId | null {
  const { types, checker } = cx;
  if (!hasOpenKeys(type, checker, new Set())) return cx.lowerType(type, at, {});
  const inner = skipParens(node);
  if (ts.isArrayLiteralExpression(inner)) {
    const elem = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    const guides = new Set(elem === undefined ? [] : inner.elements.map((element) => (ts.isSpreadElement(element) ? null : literalGuide(cx, element, elem, at))));
    const [only] = guides;
    return guides.size !== 1 || only === undefined || only === null ? null : types.array(only);
  }
  if (!ts.isObjectLiteralExpression(inner)) return cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(inner)));
  const fields: FieldDef[] = [];
  for (const member of inner.properties) {
    const name = ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member) || ts.isMethodDeclaration(member) ? propertyName(cx, member.name) : null;
    const wanted = name === null ? undefined : keyedType(type, name, checker);
    if (name === null || wanted === undefined) return null;
    const value = ts.isPropertyAssignment(member) ? member.initializer : ts.isShorthandPropertyAssignment(member) ? member.name : null;
    const ty = value === null ? cx.lowerType(wanted, at, {}) : literalGuide(cx, value, wanted, at);
    if (ty === null) return null;
    fields.push({ name, ty, optional: false, readonly: false });
  }
  return types.object(types.internShape(fields));
}

/** The type of the property `name`: its own one, or that of an index signature for the key. */
function keyedType(type: ts.Type, name: string, checker: ts.TypeChecker): ts.Type | undefined {
  const own = checker.getPropertyOfType(type, name);
  if (own !== undefined) return checker.getNonNullableType(checker.getTypeOfSymbol(own));
  const byNumber = isPosition(name) ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : undefined;
  return byNumber ?? checker.getIndexTypeOfType(type, ts.IndexKind.String);
}

/** Whether the type is a record with an index signature, or has one in a part that a literal writes. */
function hasOpenKeys(type: ts.Type, checker: ts.TypeChecker, seen: Set<ts.Type>): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  const isOpen = (part: ts.Type): boolean => hasOpenKeys(part, checker, seen);
  if (type.isUnionOrIntersection()) return type.types.some(isOpen);
  if ((type.flags & ts.TypeFlags.Object) === 0) return false;
  // isArrayType and isTupleType have established that the type is a reference.
  if (checker.isArrayType(type) || checker.isTupleType(type)) return checker.getTypeArguments(type as ts.TypeReference).some(isOpen);
  if (type.getCallSignatures().length > 0) return false;
  return checker.getIndexInfosOfType(type).length > 0 || type.getProperties().some((property) => isOpen(checker.getTypeOfSymbol(property)));
}
