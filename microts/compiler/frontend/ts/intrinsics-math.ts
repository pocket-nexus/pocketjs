// Functions of several numbers, which have one type, and the numbers of `Math` and
// `Number`.
import ts from "typescript";
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { isInteger, isNumeric, type Ty } from "../../types/ty.ts";
import { lowerExpr } from "./dispatch.ts";
import { isError, presentType } from "./exprs-kit.ts";
import { floatFor, notFloat } from "./intrinsics-convert.ts";
import type { LibraryCall } from "./intrinsics-kit.ts";
import { isOpenNumber, openType, reportMismatch, toNumber } from "./numeric.ts";
import { besideIntegers } from "./rounding.ts";

/** Which numbers a function takes, and the type of its constants where nothing else decides. */
export type Numbers = "integer" | "float" | "any";

/**
 * The first `count` arguments as numbers of one type: a constant and a rounded number take
 * the type of the others. Every one is an error once one was reported.
 */
export function elementNumbers(call: LibraryCall, count: number, kind: Numbers): readonly HirExpr[] {
  const { cx, args } = call;
  const nodes = args.slice(0, count);
  const failed = (value: HirExpr): readonly HirExpr[] => nodes.map(() => value);
  const typed: ts.Expression[] = [];
  const given: HirExpr[] = [];
  for (const node of nodes) {
    if (ts.isSpreadElement(node)) return failed(call.reject("a spread argument of this function", "use `reduce` over the array", node));
    if (isOpenNumber(node)) continue;
    const value = lowerExpr(cx, node, null);
    const number = isError(cx, value) ? value : toNumber(cx, value);
    if (number === null) return failed(call.reject(`a value of type ${cx.program.typeText(value.ty)} as an argument of this function`, "pass a number", node));
    if (isError(cx, number)) return failed(number);
    typed.push(node);
    given.push(number);
  }
  const numbers = besideIntegers(cx, given);
  const ty = numbers[0]?.ty ?? null;
  const other = numbers.find((number) => number.ty !== ty);
  if (ty !== null && other !== undefined) return failed(reportMismatch(cx, call.node, `the arguments are ${cx.program.typeText(ty)} and ${cx.program.typeText(other.ty)}`, cx.types.get(ty).kind === "float" ? ty : other.ty));
  const wanted = ty ?? defaultType(call, kind, nodes);
  return nodes.map((node) => numbers[typed.indexOf(node)] ?? lowerExpr(cx, node, wanted));
}

/** The type of constants among themselves. */
function defaultType(call: LibraryCall, kind: Numbers, nodes: readonly ts.Expression[]): TyId | null {
  const { cx, expected } = call;
  const position = expected === null ? null : presentType(cx, expected);
  if (kind === "float") return floatFor(cx, expected);
  const fits = (ty: Ty): boolean => (kind === "integer" ? isInteger(ty) : isNumeric(ty));
  return position !== null && fits(cx.types.get(position)) ? position : openType(cx, nodes);
}

/** An operation on `count` numbers of one type that yields that type. */
export function numbersOfOneType(call: LibraryCall, count: number, op: IntrinsicId, kind: Numbers): HirExpr {
  const { cx } = call;
  const values = elementNumbers(call, count, kind);
  const [first] = values;
  if (first === undefined || values.length < count) return call.reject("a call without an argument the function needs");
  const failed = values.find((value) => isError(cx, value));
  if (failed !== undefined) return failed;
  if (kind === "integer" && !isInteger(cx.types.get(first.ty))) {
    cx.error("MT2012", call.node, `the function takes integers, and the arguments are ${cx.program.typeText(first.ty)}`, { help: op === "num.idiv" || op === "num.imod" ? "divide floats with `/` and `%`" : "convert the arguments: `i32(…)`" });
    return cx.poisoned(call.node);
  }
  return call.make(op, values, first.ty);
}

/** An operation on two floats. */
export function floatPair(call: LibraryCall, name: string, op: IntrinsicId): HirExpr {
  const { cx } = call;
  const values = elementNumbers(call, 2, "float");
  const [first, second] = values;
  if (first === undefined || second === undefined) return call.reject(`\`${name}\` with one argument`, "pass both");
  if (isError(cx, first)) return first;
  if (isError(cx, second)) return second;
  return isInteger(cx.types.get(first.ty)) ? notFloat(cx, name, first, call.node) : call.make(op, [first, second], first.ty);
}

/** `Math.max(a, b, c)`, as nested operations on two numbers. */
export function extreme(call: LibraryCall, op: "num.min" | "num.max"): HirExpr {
  const { cx } = call;
  if (call.args.length === 0) return call.reject("a call without an argument the function needs");
  const values = elementNumbers(call, call.args.length, "any");
  return values.find((value) => isError(cx, value)) ?? values.reduce((left, right) => call.make(op, [left, right], left.ty));
}

/** Constants of `Math`, `Number` and the global object. They take the float type of their position. */
export const NUMBER_CONSTANTS: ReadonlyMap<string, number> = new Map([
  ["PI", Math.PI],
  ["E", Math.E],
  ["LN2", Math.LN2],
  ["LN10", Math.LN10],
  ["LOG2E", Math.LOG2E],
  ["LOG10E", Math.LOG10E],
  ["SQRT2", Math.SQRT2],
  ["SQRT1_2", Math.SQRT1_2],
  ["EPSILON", Number.EPSILON],
  ["MAX_VALUE", Number.MAX_VALUE],
  ["MIN_VALUE", Number.MIN_VALUE],
  ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
  ["MIN_SAFE_INTEGER", Number.MIN_SAFE_INTEGER],
  ["POSITIVE_INFINITY", Number.POSITIVE_INFINITY],
  ["NEGATIVE_INFINITY", Number.NEGATIVE_INFINITY],
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
]);
