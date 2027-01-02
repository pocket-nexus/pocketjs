// Expressions of the types without parts: integers, floats, booleans and texts.

import { callOf, callsYielding, callValue } from "./calls.ts";
import { type Context, MOST_NESTING } from "./context.ts";
import { fresh } from "./exprs.ts";
import { boolFromLibrary, floatFromLibrary, intFromLibrary, textFromLibrary, variantName } from "./library.ts";
import { orderedInt, orderedText } from "./order.ts";
import { place } from "./places.ts";
import { type Expr, expr } from "./tree.ts";
import { BOOL, F64, I32, STR } from "./types.ts";

/** The comparisons that order two values. */
export const OPERATORS = ["<", ">", "<=", ">="] as const;

/**
 * A condition. Equality of a string or number with a literal narrows the operand to the
 * literal, and a second test would be an error, so equality applies to computed values.
 */
export function bool(cx: Context, nesting: number): Expr {
  return cx.within(nesting, (depth) => boolAt(cx, depth));
}

function boolAt(cx: Context, nesting: number): Expr {
  const { choices, universe, profile } = cx;
  if (choices.chance(profile.libraryPercent)) {
    const made = boolFromLibrary(cx, nesting);
    if (made !== null) return made;
  }
  const kind = choices.below(nesting >= MOST_NESTING ? 6 : 14);
  if (kind < 6) return expr("boolean", int(cx, MOST_NESTING), ` ${choices.pick(OPERATORS)} `, String(choices.between(1, 9)));
  if (kind < 8) return expr("boolean", "(", int(cx, nesting + 1), ") % 2 === 0");
  if (kind < 10) {
    const found = place(cx, BOOL);
    if (found !== null) return expr("boolean", choices.chance(30) ? "!" : "", found.expr);
  }
  const arrays = cx.visible().flatMap(({ ty }) => universe.steps(ty).map((step) => step.ty).concat(ty)).filter(({ kind: type }) => type === "array");
  if (kind < 12 && arrays.length > 0) {
    const array = place(cx, choices.pick(arrays));
    if (array !== null) return expr("boolean", array.expr, `.length > ${choices.below(3)}`);
  }
  const maybe = chained(cx);
  if (maybe !== null) return expr("boolean", maybe, ` > ${choices.between(1, 5)}`);
  return expr("boolean", int(cx, MOST_NESTING), ` < ${choices.between(1, 9)}`);
}

/**
 * `(place?.n ?? 0)`. A test against `undefined` would narrow the place in both branches of
 * the statement around it; `if` statements that narrow are productions of their own.
 */
function chained(cx: Context): Expr | null {
  const { choices, universe } = cx;
  const options = cx.pool.flatMap(([ty]) => (ty.kind === "option" ? [ty] : []));
  if (options.length === 0) return null;
  const ty = choices.pick(options);
  const field = universe.fields(ty.inner).find((one) => one.ty.kind === "i32");
  const option = field === undefined ? null : place(cx, ty);
  return field === undefined || option === null ? null : expr("i32", "(", option.expr, `?.${field.name} ?? ${choices.below(9)})`);
}

/** An integer. Sums are taken modulo a small number, so nothing leaves the range of `i32`. */
export function int(cx: Context, nesting: number): Expr {
  return cx.within(nesting, (depth) => intAt(cx, depth));
}

function intAt(cx: Context, nesting: number): Expr {
  const { choices, profile } = cx;
  if (nesting <= MOST_NESTING && choices.chance(profile.orderPercent)) {
    const made = orderedInt(cx);
    if (made !== null) return made;
  }
  if (choices.chance(profile.libraryPercent)) {
    const made = intFromLibrary(cx, nesting);
    if (made !== null) return made;
  }
  const kind = choices.below(nesting >= MOST_NESTING ? 10 : 20);
  if (kind < 9) {
    const found = place(cx, I32);
    if (found !== null) return found.expr;
  }
  if (kind < 12) return fresh(cx, I32, nesting);
  if (kind < 15) return expr("i32", "(", int(cx, nesting + 1), choices.pick([" + ", " - "]), int(cx, nesting + 1), ") % 97");
  if (kind < 17) {
    const calls = callsYielding(cx, (ret) => ret.kind === "i32");
    if (calls.length > 0) return callOf(cx, choices.pick(calls), nesting);
    const called = callValue(cx, (ret) => ret.kind === "i32", nesting);
    if (called !== null) return called;
  }
  if (kind < 18) {
    const array = anyArray(cx);
    if (array !== null) return expr("i32", array.expr, ".length");
  }
  if (kind < 19) {
    const maybe = chained(cx);
    if (maybe !== null) return maybe;
  }
  return expr("i32", "(", bool(cx, nesting + 1), " ? ", int(cx, nesting + 1), " : ", int(cx, nesting + 1), ")");
}

/** A place of some array type of the program. */
export function anyArray(cx: Context) {
  const arrays = cx.pool.flatMap(([ty, weight]) => (ty.kind === "array" ? [[ty, weight] as const] : []));
  return arrays.length === 0 ? null : place(cx, cx.choices.weighted(arrays));
}

/** A float. Products are taken modulo a small number, so its text stays short enough to read. */
export function float(cx: Context, nesting: number): Expr {
  return cx.within(nesting, (depth) => floatAt(cx, depth));
}

function floatAt(cx: Context, nesting: number): Expr {
  const { choices, profile } = cx;
  if (choices.chance(Math.max(30, profile.libraryPercent))) return floatFromLibrary(cx, nesting);
  const kind = choices.below(nesting >= MOST_NESTING ? 6 : 10);
  if (kind < 5) {
    const found = place(cx, F64);
    if (found !== null) return found.expr;
  }
  if (kind < 6) return fresh(cx, F64, nesting);
  if (kind < 9) return expr("f64", "(", float(cx, nesting + 1), choices.pick([" + ", " - ", " * "]), float(cx, nesting + 1), ") % 97");
  return expr("f64", "(", bool(cx, nesting + 1), " ? ", float(cx, nesting + 1), " : ", float(cx, nesting + 1), ")");
}

export function str(cx: Context, nesting: number): Expr {
  const { choices, profile } = cx;
  if (nesting <= MOST_NESTING && choices.chance(profile.orderPercent)) {
    const made = orderedText(cx);
    if (made !== null) return made;
  }
  if (choices.chance(profile.libraryPercent)) return textFromLibrary(cx, nesting);
  const variant = choices.chance(15) ? variantName(cx) : null;
  if (variant !== null) return variant;
  const kind = choices.below(10);
  if (kind < 5) {
    const found = place(cx, STR);
    if (found !== null) return found.expr;
  }
  if (kind < 7 && nesting < MOST_NESTING) return expr("string", "`${", int(cx, nesting + 1), "}`");
  return fresh(cx, STR, nesting);
}
