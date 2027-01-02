// Unary and binary operators.
//
// MIR has the operators on numbers, `bool` and enums. A newtype is unwrapped, a string is
// compared by a runtime operation, and an option is compared case by case.

import type { HirBinaryExpr, HirExpr, HirFieldExpr, HirUnaryExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirBinaryOp, Operand } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { operandValue, type PlaceRef, type Target } from "./binding.ts";
import { convert, unwrapAll } from "./coerce-convert.ts";
import type { FnCx } from "./context.ts";
import { hasEffect, lowerExpr, lowerOperands } from "./expr.ts";
import { lowerReadObject, lowerReadPlace, variantNames } from "./place.ts";
import { hasValue, holdsNull, ifPresent, isPresent, not } from "./place-option.ts";
import { projectTarget, readTarget, refOf, valueOf, withTarget } from "./targets.ts";

export function lowerUnary(cx: FnCx, expr: HirUnaryExpr): Operand {
  const { op: operator, operand } = expr;
  switch (operator) {
    case "isSome":
      return hasValue(cx, lowerReadPlace(cx, operand));
    case "isNull":
      return holdsNull(cx, lowerReadPlace(cx, operand));
    case "isUndefined":
      return not(cx, isPresent(cx, lowerReadPlace(cx, operand)));
    case "not":
      return not(cx, lowerExpr(cx, operand));
    case "neg":
    case "bitNot":
      return cx.temp(cx.ty(expr), rv.unary(operator, lowerExpr(cx, operand)));
    default:
      return unreachable(operator, "unary operator");
  }
}

export function lowerBinary(cx: FnCx, expr: HirBinaryExpr): Operand {
  const { op: operator, left, right } = expr;
  if (operator === "eq" || operator === "ne") {
    const member = comparesMember(cx, left, right) ?? comparesMember(cx, right, left);
    if (member !== null) return operator === "eq" ? member : not(cx, member);
    if (cx.shared.types.get(left.ty).kind === "option") {
      const equal = optionsEqual(cx, left, right);
      return operator === "eq" ? equal : not(cx, equal);
    }
  }
  const [a, b] = lowerOperands(cx, [left, right]);
  if (a === undefined || b === undefined) return bug("a binary operation has two operands");
  return operate(cx, operator, a, b);
}

/** The result of an operator on two values of one type that is no option. */
export function operate(cx: FnCx, operator: MirBinaryOp, left: Operand, right: Operand): Operand {
  const { types } = cx.shared;
  const [a, b] = [unwrapAll(cx, left), unwrapAll(cx, right)];
  const ty = operandType(a);
  const { kind } = types.get(ty);
  switch (operator) {
    case "eq":
    case "ne": {
      if (kind !== "str") return cx.temp(types.bool, rv.binary(operator, a, b));
      const equal = cx.temp(types.bool, rv.rt("text.eq", [a, b], types.bool));
      return operator === "eq" ? equal : not(cx, equal);
    }
    case "lt":
    case "le":
    case "gt":
    case "ge": {
      if (kind !== "str") return cx.temp(types.bool, rv.binary(operator, a, b));
      const order = cx.temp(types.i32, rv.rt("text.compare", [a, b], types.i32), "order");
      return cx.temp(types.bool, rv.binary(operator, order, cx.f.i32(0)));
    }
    case "add":
    case "sub":
    case "mul":
    case "div":
    case "rem":
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return cx.temp(ty, rv.binary(operator, a, b));
    default:
      return unreachable(operator, "binary operator");
  }
}

/** A comparison of the discriminant of a union with one of its values: a test of the member. */
function comparesMember(cx: FnCx, tag: HirExpr, literal: HirExpr): Operand | null {
  const value = literalOf(cx, literal);
  if (value === null || tag.kind !== "field" || !isDiscriminant(cx, tag)) return null;
  const { f } = cx;
  const union = lowerReadObject(cx, tag.object);
  const name = memberTagged(cx, union.ty, value);
  if (name === null) return f.bool(false);
  const result = cx.slot(cx.shared.types.bool);
  const member = { pattern: { kind: "variant" as const, name }, body: () => f.assign(result, rv.use(f.bool(true))) };
  const rest = { pattern: { kind: "default" as const }, body: () => f.assign(result, rv.use(f.bool(false))) };
  withTarget(cx, union, (place) => f.match(place, [member, rest], { exhaustive: true }));
  return op.read(result);
}

/** Whether a property is the one that tells the members of a union apart. */
export function isDiscriminant(cx: FnCx, expr: HirFieldExpr): boolean {
  const { types } = cx.shared;
  const union = types.get(cx.ty(expr.object));
  return union.kind === "union" && types.unionDef(union.def).discriminant === expr.name;
}

/** The name of the variant whose discriminant has a value; null when there is none. */
export function memberTagged(cx: FnCx, union: TyId, tag: string | number | boolean): string | null {
  const { types } = cx.shared;
  const index = types.unionDef(expectKind(types.get(union), "union").def).variants.findIndex((variant) => variant.tag === tag);
  return index < 0 ? null : (variantNames(cx.shared, union)[index] ?? bug("a member of a union without a name"));
}

/** The value of a constant of a type with a fixed set of values. */
export function literalOf(cx: FnCx, expr: HirExpr): string | number | boolean | null {
  if (expr.kind === "enumLit") return cx.shared.types.enumDef(expr.def).variants[expr.variant] ?? bug("an enum literal without a value");
  if (expr.kind === "literal" && expr.value.kind === "bool") return expr.value.value;
  return expr.kind === "coerce" && expr.how === "enum-widen" ? literalOf(cx, expr.value) : null;
}

// ------------------------------------------------------------------------------------
// Options
// ------------------------------------------------------------------------------------

/** One side of a comparison of options, or what an option on that side holds. */
type Side =
  | { readonly kind: "absent" }
  /** A present value, such as the `3` of `x === 3`. */
  | { readonly kind: "some"; readonly held: Side }
  /** An option whose presence is known at run time. */
  | { readonly kind: "option"; readonly ref: PlaceRef }
  /** A value of a type that is no option. */
  | { readonly kind: "value"; readonly value: Operand };

function optionsEqual(cx: FnCx, left: HirExpr, right: HirExpr): Operand {
  const a = side(cx, left, hasEffect(cx, right));
  return sidesEqual(cx, a, side(cx, right, false));
}

/** `keep`: what is evaluated next can change the value. */
function side(cx: FnCx, expr: HirExpr, keep: boolean): Side {
  const { types } = cx.shared;
  const kept = (value: Operand) => (keep ? cx.keep(value) : value);
  const option = types.get(cx.ty(expr));
  if (option.kind !== "option") return { kind: "value", value: kept(lowerExpr(cx, expr)) };
  if (expr.kind === "literal") return { kind: "absent" };
  if (expr.kind === "coerce" && expr.how === "some") {
    const { inner } = option;
    if (cx.ty(expr.value) === inner) return { kind: "some", held: side(cx, expr.value, keep) };
    return { kind: "some", held: sideOf(cx, refOf(cx, operandValue(kept(convert(cx, lowerExpr(cx, expr.value), inner))))) };
  }
  const ref = lowerReadPlace(cx, expr);
  return { kind: "option", ref: keep ? refOf(cx, operandValue(cx.keep(valueOf(cx, ref)))) : ref };
}

/** What a location holds. */
function sideOf(cx: FnCx, ref: PlaceRef): Side {
  const isOption = cx.shared.types.get(ref.ty).kind === "option";
  return isOption ? { kind: "option", ref } : { kind: "value", value: valueOf(cx, ref) };
}

function sidesEqual(cx: FnCx, a: Side, b: Side): Operand {
  const { f } = cx;
  if (a.kind === "value" || b.kind === "value") {
    return a.kind === "value" && b.kind === "value" ? valuesEqual(cx, a.value, b.value) : bug("a comparison of an option with a value that is none");
  }
  if (a.kind !== "option") {
    if (b.kind === "option") return sidesEqual(cx, b, a);
    return a.kind === "some" && b.kind === "some" ? sidesEqual(cx, a.held, b.held) : f.bool(a.kind === b.kind);
  }
  if (b.kind === "absent") return not(cx, isPresent(cx, a.ref));
  const result = cx.slot(cx.shared.types.bool);
  const set = (value: Operand) => f.assign(result, rv.use(value));
  ifPresent(
    cx,
    a.ref,
    (payload) => {
      const held = sideOf(cx, payload);
      if (b.kind === "some") return set(sidesEqual(cx, held, b.held));
      ifPresent(cx, b.ref, (other) => set(sidesEqual(cx, held, sideOf(cx, other))), () => set(f.bool(false)));
    },
    () => set(b.kind === "some" ? f.bool(false) : not(cx, isPresent(cx, b.ref))),
  );
  return op.read(result);
}

/** `null` is the only value of its type, so two of them are equal without a test. */
function valuesEqual(cx: FnCx, a: Operand, b: Operand): Operand {
  return operandType(a) === cx.shared.types.null ? cx.f.bool(true) : operate(cx, "eq", a, b);
}

/** Whether a location holds a constant of its type: a label of a `switch`. */
export function equalsLabel(cx: FnCx, at: PlaceRef, label: HirExpr): Operand {
  return sidesEqual(cx, sideOf(cx, at), side(cx, label, false));
}

/** The location inside every newtype around it. */
export function insideNewtypes(cx: FnCx, at: Target): Target {
  return cx.shared.types.get(at.ty).kind === "newtype" ? insideNewtypes(cx, projectTarget(cx, at, proj.inner)) : at;
}
