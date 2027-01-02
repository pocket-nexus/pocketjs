// num.*: scalar arithmetic that is not an operator, and the readers of numbers.

import { bug } from "../../support/assert.ts";
import { intSpec, roundFloat, saturateInt, wrapInt } from "../interp-num.ts";
import { expectIndex, expectNumeric, expectText, type Value } from "../interp-value.ts";
import { arg, argType, pure, type RtImpl, type RtUse } from "./op.ts";
import { parseFloatPrefix, parseIntPrefix, parseNumber } from "./parse-number.ts";

/** An operation with one rule for the integers and one for the floats. Operands and result have one type. */
function numeric(integer: (...args: readonly bigint[]) => bigint, float: (...args: readonly number[]) => number): RtImpl {
  return pure((args, use) => {
    const ty = use.types.get(use.ty);
    const spec = intSpec(ty);
    const numbers = args.map(expectNumeric);
    return spec === undefined ? roundFloat(float(...numbers.map(Number)), ty) : wrapInt(integer(...numbers.map(BigInt)), spec);
  });
}

const floatOnly = (): number => bug("an integer operation on floats");

/** Rounds a float to an integer; the result is limited to the range of its type, and NaN gives 0. */
const toInt = (round: (value: number) => number): RtImpl =>
  pure((args, use) => saturateInt(round(Number(expectNumeric(arg(args, 0)))), intSpec(use.types.get(use.ty)) ?? bug("a rounding to a type that is not an integer")));

/** A test that holds for every integer or for none. */
const test = (float: (value: number) => boolean, integer: boolean): RtImpl =>
  pure((args, use) => (use.types.get(argType(use, 0)).kind === "float" ? float(Number(expectNumeric(arg(args, 0)))) : integer));

const float = (value: number, use: RtUse): Value => roundFloat(value, use.types.get(use.ty));

const least = (a = 0n, b = 0n): bigint => (a < b ? a : b);
const greatest = (a = 0n, b = 0n): bigint => (a > b ? a : b);

export const NUM = {
  "num.truncToInt": toInt(Math.trunc),
  "num.floorToInt": toInt(Math.floor),
  "num.ceilToInt": toInt(Math.ceil),
  "num.roundToInt": toInt(Math.round),
  // A zero divisor gives 0. The quotient of the minimum and -1 wraps to the minimum.
  "num.idiv": numeric((a = 0n, b = 0n) => (b === 0n ? 0n : a / b), floatOnly),
  "num.imod": numeric((a = 0n, b = 0n) => (b === 0n ? 0n : a % b), floatOnly),
  "num.min": numeric(least, Math.min),
  "num.max": numeric(greatest, Math.max),
  "num.abs": numeric((a = 0n) => (a < 0n ? -a : a), (a = 0) => Math.abs(a)),
  // The upper bound wins when the bounds cross.
  "num.clamp": numeric((a, lower, upper) => least(greatest(a, lower), upper), (a = 0, lower = 0, upper = 0) => Math.min(Math.max(a, lower), upper)),
  "num.sign": numeric((a = 0n) => (a > 0n ? 1n : a < 0n ? -1n : 0n), (a = 0) => Math.sign(a)),
  "num.isNaN": test(Number.isNaN, false),
  "num.isFinite": test(Number.isFinite, true),
  "num.isInteger": test(Number.isInteger, true),
  "num.parseInt": pure((args, use) => float(parseIntPrefix(expectText(arg(args, 0)), expectIndex(arg(args, 1))), use)),
  "num.parseFloat": pure((args, use) => float(parseFloatPrefix(expectText(arg(args, 0))), use)),
  "num.fromString": pure((args, use) => float(parseNumber(expectText(arg(args, 0))), use)),
} as const;
