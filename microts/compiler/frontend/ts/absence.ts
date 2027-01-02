// Values that can be `undefined` or `null`.
//
// A test names an absent value and not a position in the type, so a generic function keeps
// the name and each instance answers it for its own type. A type that admits both absent
// values is an option in an option; the functions here are the ones that follow that nesting.
import type { HirExpr, HirNarrowProof } from "../../hir/nodes.ts";
import type { LocalId, TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import { ABSENCES, absencesOf, admits, presentPart, withAbsences } from "../../types/absence.ts";
import type { Absence } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";

/** What a comparison asks for: one absent value, or either, as `== null` does. */
export type AbsenceTest = Absence | "either";

/** Whether the type depends on a type parameter that stands for the value itself: an argument for it can admit an absent value. */
export function isOpen(cx: FnContext, ty: TyId): boolean {
  return cx.types.get(presentPart(cx.types, ty)).kind === "param";
}

/** The absent value at a type that admits it. */
export function absentValue(cx: FnContext, absent: Absence, ty: TyId, span: Span): HirExpr {
  if (absent === "null") return cx.hir.nullLit(ty, span);
  return ty === cx.types.unit ? cx.hir.unitLit(span) : cx.hir.none(ty, span);
}

/** The absent value the expression is, when it is written as a constant at the type of that value alone. */
export function absentLiteral(cx: FnContext, expr: HirExpr): Absence | null {
  if (expr.kind !== "literal") return null;
  if (expr.value.kind === "unit") return "undefined";
  return expr.value.kind === "null" && expr.ty === cx.types.null ? "null" : null;
}

/** An absent value of a type that has no other one, after the effects of the expression that yields it. */
export function absentAt(cx: FnContext, value: HirExpr, absent: Absence, ty: TyId): HirExpr {
  const { hir } = cx;
  const constant = absentValue(cx, absent, ty, value.span);
  return absentLiteral(cx, value) !== null ? constant : hir.expr("seq", { stmts: [hir.exprStmt(value)], value: constant }, ty, value.span);
}

/** `x === undefined`, `x === null` or `x == null` as a `bool`. */
export function testAbsence(cx: FnContext, value: HirExpr, test: AbsenceTest, span: Span): HirExpr {
  const { types, hir } = cx;
  const own = absencesOf(types, value.ty);
  const not = (operand: HirExpr): HirExpr => hir.unary("not", operand, span);
  if (test === "either") return not(hir.unary("isSome", value, span));
  // The one absent value of a type without parameters is the absence of its value.
  if (own.length === 1 && own[0] === test && types.get(value.ty).kind === "option" && !isOpen(cx, value.ty)) return not(hir.unary("isSome", value, span));
  return hir.unary(test === "null" ? "isNull" : "isUndefined", value, span);
}

/** Whether the type alone answers the test: null when a value of it can be either way. */
export function answeredByType(cx: FnContext, ty: TyId, test: AbsenceTest): boolean | null {
  const { types } = cx;
  if (isOpen(cx, ty)) return null;
  const own = absencesOf(types, ty);
  const asked = own.filter((absent) => test === "either" || absent === test);
  if (asked.length === 0) return types.get(ty).kind === "never" ? null : false;
  return asked.length === own.length && presentPart(types, ty) === types.never ? true : null;
}

/**
 * The value as control flow found it, without the narrowing that took out one of two absent
 * values: a use that treats both alike reads the place itself, which a name can stand for.
 */
export function withEitherAbsence(cx: FnContext, value: HirExpr): HirExpr {
  const isPartial = value.kind === "narrow" && value.how === "some" && value.proof !== "assert" && value.ty !== presentPart(cx.types, value.ty);
  return isPartial ? value.value : value;
}

/**
 * The value a test of the program asks about (`?.`, `??`, a comparison with an absent value):
 * as its place stores it, when that can be absent. The checker can take the value for present
 * where code in between has assigned the place, and the test finds the value that is there.
 */
export function retested(cx: FnContext, value: HirExpr): HirExpr {
  let stored = value;
  for (let at = value; at.kind === "narrow" && at.proof !== "assert"; at = at.value) if (cx.types.get(at.value.ty).kind === "option") stored = at.value;
  return stored;
}

/** The value with every absent value an argument for its type parameter can admit: what `??` has to look for. */
export function liftedOpen(cx: FnContext, value: HirExpr): HirExpr {
  const { types, hir } = cx;
  return types.get(value.ty).kind === "param" ? hir.coerce("some", value, withAbsences(types, value.ty, ABSENCES)) : value;
}

/** The value without some of the absent values of its type, which control flow or the author rules out. */
export function withoutAbsences(cx: FnContext, value: HirExpr, excluded: readonly Absence[], proof: HirNarrowProof): HirExpr {
  const { types, hir } = cx;
  const left = absencesOf(types, value.ty).filter((absent) => !excluded.includes(absent));
  const ty = withAbsences(types, presentPart(types, value.ty), left);
  return ty === value.ty ? value : hir.narrow("some", proof, value, ty);
}

/** An optional chain: `build` makes the rest from the local that names the value `base` holds, which is neither `undefined` nor `null`. */
export function chain(cx: FnContext, base: HirExpr, build: (binder: HirExpr) => HirExpr, span: Span): HirExpr {
  const whole = withEitherAbsence(cx, base);
  return chainAt(cx, whole, presentPart(cx.types, whole.ty), build, span);
}

function chainAt(cx: FnContext, base: HirExpr, ty: TyId, build: (binder: HirExpr) => HirExpr, span: Span): HirExpr {
  const { hir } = cx;
  const binder: LocalId = cx.local({ name: "present", ty, mutable: false, origin: "binder", span: base.span });
  return hir.optChain(base, binder, build(hir.localRef(binder, base.span)), span);
}

/**
 * An optional value as one of the type `to`, which admits every absent value of its type: each
 * absent value stays what it is, and `convert` takes the present value to the present part of `to`.
 */
export function mapPresent(cx: FnContext, value: HirExpr, to: TyId, convert: (present: HirExpr) => HirExpr): HirExpr {
  const { types, hir } = cx;
  if (value.ty === to) return value;
  const from = types.get(value.ty);
  const target = types.get(to);
  if (target.kind !== "option") return convert(value);
  if (from.kind === "option" && from.absent === target.absent) {
    const mapped = chainAt(cx, value, from.inner, (held) => mapPresent(cx, held, target.inner, convert), value.span);
    if (mapped.ty === types.error || target.absent === "undefined") return mapped;
    // The chain yields `undefined` where the value is `null`, and the converted value is neither.
    return hir.expr("logical", { op: "coalesce", left: mapped, right: absentValue(cx, "null", to, value.span) }, to, value.span);
  }
  const inner = mapPresent(cx, value, target.inner, convert);
  return inner.ty === types.error ? inner : hir.coerce("some", inner, to);
}

/** Whether the type admits the absent value. */
export function canBe(cx: FnContext, ty: TyId, absent: Absence): boolean {
  return admits(cx.types, ty, absent);
}
