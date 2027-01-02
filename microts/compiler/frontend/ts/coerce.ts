// Conversions the checker applies without writing them.
import ts from "typescript";
import type { HirArrayExpr, HirArrayPart, HirCoerceKind, HirExpr, HirObjectExpr, HirObjectPart } from "../../hir/nodes.ts";
import { findCoercion, findNarrowing } from "../../hir/verify-coerce.ts";
import type { ShapeId, TyId } from "../../support/ids.ts";
import { absencesOf } from "../../types/absence.ts";
import { type Absence, isInteger, isNumeric, type Ty } from "../../types/ty.ts";
import { absentAt, absentLiteral, absentValue, canBe, mapPresent, withoutAbsences } from "./absence.ts";
import { wrapFunction } from "./adapt.ts";
import { reportForeign } from "./coerce-class.ts";
import { changesNumber, joinTypes, type Joined } from "./coerce-join.ts";
import { truthiness } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import type { ExpectedFn } from "./entities.ts";
import { drop, isOption, presentType, queryOf } from "./exprs-kit.ts";
import { constraintOf, readElement } from "./members.ts";
import { constantAs, constantOfLiteral, literalsAs, toNumber } from "./numeric.ts";
import { readerOf } from "./reread.ts";
import { roundedTo } from "./rounding.ts";
import { enumOf, literalsOf } from "./types-literal.ts";

/**
 * The value as a value of `expected`. Reports at `at` and returns an error when no
 * conversion exists. Two number types have none: the author converts with `f32(x)`. An
 * operand or a target of type `error` has been reported, and the value passes as it is.
 *
 * The checker has accepted the value in this position. Where its type is larger than the
 * target, control flow has made it smaller, and the conversion is a `narrow`.
 */
export function coerceTo(cx: FnContext, value: HirExpr, expected: TyId, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  if (value.ty === expected || value.ty === types.error || expected === types.error) return value;
  const from = types.get(value.ty);
  const to = types.get(expected);
  const literal = retype(cx, value, expected);
  if (literal !== null) return literal;
  const rounded = roundedTo(cx, value, expected);
  if (rounded !== null) return coerceTo(cx, rounded, expected, at);
  const number = literalsAs(cx, value, to.kind === "newtype" ? types.newtype(to.def).base : expected);
  if (number !== null) return coerceTo(cx, number, expected, at);

  if (from.kind === "never") return hir.coerce("from-never", value, expected);
  if (to.kind === "never") return hir.narrow("never", "flow", value, expected);
  if (to.kind === "unit") return drop(cx, value);
  const nothing = onlyAbsence(from.kind);
  if (nothing !== null && canBe(cx, expected, nothing)) return absentAt(cx, value, nothing, expected);
  if (from.kind === "fn" && to.kind === "fn") {
    const wrapped = wrapFunction(cx, value, expected, at);
    return wrapped ?? reject(cx, value, expected, at);
  }
  if (to.kind === "option" && from.kind !== "option") {
    const inner = coerceTo(cx, value, to.inner, at);
    return inner.ty === types.error ? inner : hir.coerce("some", inner, expected);
  }

  const how = conversionOf(cx, value.ty, expected);
  if (how !== null && !changesNumber(types, constraintOf(cx, value.ty), expected)) return hir.coerce(how, value, expected);
  if (from.kind === "option") {
    // A callback that is asked a question may answer with any value, and an absent one is a no.
    if (to.kind === "bool") return truthiness(cx, value, at);
    const ruledOut = absencesOf(types, value.ty).filter((absent) => !canBe(cx, expected, absent));
    if (ruledOut.length > 0) return coerceTo(cx, withoutAbsences(cx, value, ruledOut, cx.claims.proofAt(at)), expected, at);
    // The conversion of the value has no form of its own inside `map-option`.
    const mapped = mapPresent(cx, value, expected, (present) => coerceTo(cx, present, presentType(cx, expected), at));
    return mapped.ty === expected || mapped.ty === types.error ? mapped : reject(cx, value, expected, at);
  }
  const narrowing = how === null ? findNarrowing(types, value.ty, expected) : null;
  if (narrowing !== null) return hir.narrow(narrowing, cx.claims.proofAt(at), value, expected);
  const shared = sharedLiterals(cx, value.ty, expected);
  if (shared !== null) return coerceTo(cx, hir.narrow("subenum", cx.claims.proofAt(at), value, shared), expected, at);
  if (from.kind === "newtype" && converts(cx, types.newtype(from.def).base, expected)) return coerceTo(cx, hir.coerce("newtype-unwrap", value, types.newtype(from.def).base), expected, at);
  if (to.kind === "bool") return truthiness(cx, value, at);
  return elementwise(cx, value, expected, at) ?? reject(cx, value, expected, at);
}

/**
 * The literals two sets have in common: `"x"` of `"x" | "y"` and `"x" | "no"`. The checker takes a value
 * of the first set where the second is expected only after control flow has ruled out the others.
 * Null when a type is no set of literals, and when the sets have no common value.
 */
function sharedLiterals(cx: FnContext, from: TyId, to: TyId): TyId | null {
  const { types } = cx;
  const target = literalsOf(types, to);
  const shared = target === null ? [] : (literalsOf(types, from) ?? []).filter((value) => target.includes(value));
  return shared.length === 0 ? null : enumOf(types, shared);
}

/** A list of literal numbers as an array of a number type: `RATES as readonly number[]`. Each element converts on its own. */
function elementwise(cx: FnContext, value: HirExpr, expected: TyId, at: ts.Node): HirExpr | null {
  const { types, hir } = cx;
  const source = types.get(value.ty);
  const elem = types.elementType(expected);
  const length = source.kind === "fixed" ? source.len : source.kind === "tuple" ? source.elems.length : null;
  if (length === null || elem === undefined || !isNumeric(types.get(elem))) return null;
  return cx.sequence(value.span, () => {
    const again = readerOf(cx, value, true);
    const items = Array.from({ length }, (_, i) => coerceTo(cx, readElement(cx, again(), i, at), elem, at));
    return items.find((item) => item.ty === types.error) ?? hir.expr("array", { parts: items.map((item): HirArrayPart => ({ kind: "item", value: item })) }, expected, value.span);
  });
}

/** The absent value a type of that kind consists of. */
function onlyAbsence(kind: Ty["kind"]): Absence | null {
  return kind === "unit" ? "undefined" : kind === "null" ? "null" : null;
}

/** A position, a length or a count: an integer of any type. Null for a value that is none. */
export function integerOf(cx: FnContext, value: HirExpr): HirExpr | null {
  const number = toNumber(cx, value);
  return number === null || isInteger(cx.types.get(number.ty)) ? number : roundedTo(cx, number, cx.types.i32);
}

/** The right side of `??=` on a place of the option type `ty`: a value that is always present has the type below the option. */
export function fallbackOf(cx: FnContext, value: HirExpr, ty: TyId, at: ts.Node): HirExpr {
  const inner = presentType(cx, ty);
  const canStayAbsent = absencesOf(cx.types, value.ty).length > 0;
  return coerceTo(cx, value, converts(cx, value.ty, inner) || !canStayAbsent ? inner : ty, at);
}

/** Whether `coerceTo` converts between the types with a `coerce` node, and no number type changes. */
export function converts(cx: FnContext, from: TyId, to: TyId): boolean {
  return from === to || (conversionOf(cx, from, to) !== null && !changesNumber(cx.types, constraintOf(cx, from), to));
}

/** A value of a type parameter converts to what its constraint converts to. */
function conversionOf(cx: FnContext, from: TyId, to: TyId): HirCoerceKind | null {
  return findCoercion(cx.types, from, to, (ty) => constraintOf(cx, ty));
}

/**
 * A literal, or a choice between literals, written again at another type: a literal has no
 * type of its own that a position could disagree with. The properties of an object literal
 * and the elements of an array literal convert one by one. Null when `value` is anything
 * else or the type does not have the value.
 */
export function retype(cx: FnContext, value: HirExpr, expected: TyId): HirExpr | null {
  const { types, hir } = cx;
  if (value.kind === "cond") {
    if (!isLiteralTree(value.then) || !isLiteralTree(value.else)) return null;
    const then = retype(cx, value.then, expected);
    const otherwise = then === null ? null : retype(cx, value.else, expected);
    return then === null || otherwise === null ? null : hir.expr("cond", { cond: value.cond, then, else: otherwise }, expected, value.span);
  }
  if (value.ty === expected && isLiteralTree(value)) return value;
  const to = types.get(expected);
  if (to.kind === "option" && !isOption(cx, value.ty) && absentLiteral(cx, value) === null) {
    const inner = retype(cx, value, to.inner);
    return inner === null ? null : hir.coerce("some", inner, expected);
  }
  if (value.kind === "object" && to.kind === "object") return retypeObject(cx, value, to.shape, expected);
  if (value.kind === "array" && to.kind === "array") return retypeArray(cx, value, to.elem, expected);
  if (value.kind !== "literal") return null;
  // `"left"` of `("left" | "right") & { __newtype?: "Side" }`. A number takes the type in one step.
  if (to.kind === "newtype" && types.get(types.newtype(to.def).base).kind === "enum") {
    const inner = retype(cx, value, types.newtype(to.def).base);
    return inner === null ? null : hir.coerce("newtype-wrap", inner, expected);
  }
  const number = constantOfLiteral(cx, value);
  if (number !== null) {
    if (to.kind === "enum" && types.enumDef(to.def).variants.includes(number.value)) return hir.enumLit(to.def, number.value, value.span);
    const isNumber = isNumeric(to) || (to.kind === "newtype" && isNumeric(types.get(types.newtype(to.def).base)));
    return isNumber ? constantAs(cx, number, expected, value.span) : null;
  }
  const { value: constant } = value;
  const isMember = (constant.kind === "str" || constant.kind === "bool") && to.kind === "enum" && types.enumDef(to.def).variants.includes(constant.value);
  return isMember && to.kind === "enum" ? hir.enumLit(to.def, constant.value, value.span) : null;
}

function isLiteralTree(value: HirExpr): boolean {
  if (value.kind === "cond") return isLiteralTree(value.then) && isLiteralTree(value.else);
  return value.kind === "literal" || value.kind === "object" || value.kind === "array";
}

/** The literal has every property the shape asks for and no other one. It is no instance of a class. */
function retypeObject(cx: FnContext, value: HirObjectExpr, shape: ShapeId, expected: TyId): HirExpr | null {
  const { types, hir } = cx;
  if (types.isClass(shape)) return null;
  const names = new Set<string>();
  const parts: HirObjectPart[] = [];
  for (const part of value.parts) {
    const field = part.kind === "field" ? types.fieldOf(shape, part.name) : undefined;
    const converted = field === undefined ? null : retypePart(cx, part.value, types.valueType(field));
    if (part.kind !== "field" || converted === null) return null;
    names.add(part.name);
    parts.push({ ...part, value: converted });
  }
  const isComplete = types.shape(shape).fields.every(({ name, optional }) => optional || names.has(name));
  return isComplete ? hir.expr("object", { shape, parts }, expected, value.span) : null;
}

function retypeArray(cx: FnContext, value: HirArrayExpr, elem: TyId, expected: TyId): HirExpr | null {
  const parts: HirArrayPart[] = [];
  for (const part of value.parts) {
    const converted = part.kind === "item" ? retypePart(cx, part.value, elem) : null;
    if (converted === null) return null;
    parts.push({ kind: "item", value: converted });
  }
  return cx.hir.expr("array", { parts }, expected, value.span);
}

/** A part of a literal at the type it has in another one. */
function retypePart(cx: FnContext, value: HirExpr, expected: TyId): HirExpr | null {
  const { types, hir } = cx;
  if (value.ty === expected) return value;
  const literal = retype(cx, value, expected);
  if (literal !== null) return literal;
  const nothing = absentLiteral(cx, value);
  if (nothing !== null && canBe(cx, expected, nothing)) return absentValue(cx, nothing, expected, value.span);
  const how = converts(cx, value.ty, expected) ? conversionOf(cx, value.ty, expected) : null;
  return how === null || types.get(value.ty).kind === "never" ? null : hir.coerce(how, value, expected);
}

function reject(cx: FnContext, value: HirExpr, expected: TyId, at: ts.Node): HirExpr {
  const { types, program } = cx;
  // A part of one of the types was reported.
  const query = queryOf(cx);
  if (query.defect(value.ty) === "error" || query.defect(expected) === "error") return cx.poisoned(at);
  if (reportForeign(cx, value.ty, expected, at)) return cx.poisoned(at);
  const from = program.typeText(value.ty);
  const to = program.typeText(expected);
  const number = types.get(presentType(cx, expected));
  const isNumber = isNumeric(number) || number.kind === "newtype";
  if (changesNumber(types, value.ty, expected)) {
    const name = program.typeText(number.kind === "newtype" ? types.newtype(number.def).base : presentType(cx, expected));
    cx.error("MT2007", at, `the value is ${from} and the type here is ${to}`, {
      help: isNumber ? `convert it: \`${name}(…)\`` : "give the numbers in both types one number type",
    });
    return cx.poisoned(at);
  }
  const method = missingMethod(cx, value.ty, expected, at);
  if (method !== null) {
    cx.error("MT2004", at, `the value is an instance of ${from}, and ${to} calls its method ${method} without knowing the class`, {
      help: "use the class itself as the type, or an interface with data and function properties",
    });
    return cx.poisoned(at);
  }
  cx.error("MT2008", at, `the value is ${from}, which does not convert to ${to}`);
  return cx.poisoned(at);
}

/** A property of the target the source type has as a method of a class: it is no part of the value. */
function missingMethod(cx: FnContext, from: TyId, to: TyId, at: ts.Node): string | null {
  const { types } = cx;
  const source = types.get(from);
  const target = types.get(presentType(cx, to));
  if (source.kind !== "object" || target.kind !== "object" || !ts.isExpression(at)) return null;
  const type = cx.tsType(at);
  for (const { name, optional } of types.shape(target.shape).fields) {
    if (optional || types.fieldOf(source.shape, name) !== undefined) continue;
    const member = cx.checker.getPropertyOfType(type, name);
    if (member !== undefined && (member.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) !== 0) return name;
  }
  return null;
}

/**
 * The one type a conditional, an array literal or the `return`s of a function give their
 * values: each value converts to it. Reports at `at` and returns null when there is none.
 * `values` is not empty; an error among them makes the result `error`.
 */
export function commonType(cx: FnContext, values: readonly Joined[], at: ts.Node): TyId | null {
  const { types, program } = cx;
  if (values.some((value) => value.ty === types.error)) return types.error;
  const joined = joinTypes(cx, values, at);
  if (joined !== null) return joined;
  const names = [...new Set(values.map((value) => program.typeText(value.ty)))];
  cx.error("MT2008", at, `the values have the types ${names.join(" and ")}, and none converts to the other`, { help: "annotate the type" });
  return null;
}

/**
 * The value an unannotated variable, field or result stores. The type of a single literal
 * is that of the value and not of the place: `true` is stored as a `bool`.
 */
export function widenInferred(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  const ty = types.get(value.ty);
  if (ty.kind !== "enum" || !types.enumDef(ty.def).variants.every((variant) => typeof variant === "boolean")) return value;
  return hir.coerce("enum-widen", value, types.bool);
}

/** What a position of type `expected` asks of a lambda: the function type below an option. */
export function expectedFn(cx: FnContext, expected: TyId | null): ExpectedFn | null {
  if (expected === null) return null;
  const ty = cx.types.get(expected);
  if (ty.kind === "option") return expectedFn(cx, ty.inner);
  return ty.kind === "fn" ? ty : null;
}
