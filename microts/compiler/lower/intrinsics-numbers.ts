// Numbers and mathematics. Each intrinsic is one runtime operation or one operator.

import { rv } from "../mir/construct.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import { lowerOperands } from "./expr.ts";
import { direct } from "./intrinsics-args.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";

const cast: IntrinsicLowering = (cx, expr) => {
  const [value = bug("a conversion has an operand")] = lowerOperands(cx, expr.args);
  const ty = cx.ty(expr);
  return operandType(value) === ty ? value : cx.temp(ty, rv.cast(value, ty));
};

/** The multiplication of two 32-bit integers wraps. */
const imul: IntrinsicLowering = (cx, expr) => {
  const [a = bug("a product has two factors"), b = bug("a product has two factors")] = lowerOperands(cx, expr.args);
  return cx.temp(cx.ty(expr), rv.binary("mul", a, b));
};

export const NUMBERS = {
  "num.cast": cast,
  "num.truncToInt": direct("num.truncToInt"),
  "num.floorToInt": direct("num.floorToInt"),
  "num.ceilToInt": direct("num.ceilToInt"),
  "num.roundToInt": direct("num.roundToInt"),
  "num.idiv": direct("num.idiv"),
  "num.imod": direct("num.imod"),
  "num.min": direct("num.min"),
  "num.max": direct("num.max"),
  "num.abs": direct("num.abs"),
  "num.clamp": direct("num.clamp"),
  "num.sign": direct("num.sign"),
  "num.isNaN": direct("num.isNaN"),
  "num.isFinite": direct("num.isFinite"),
  "num.isInteger": direct("num.isInteger"),
  "num.toFixed": direct("text.toFixed"),
  // The radix 0 stands for an omitted one: the text says whether it is decimal or hexadecimal.
  "num.parseInt": direct("num.parseInt", (cx) => [cx.f.i32(0)]),
  "num.parseFloat": direct("num.parseFloat"),
  "num.fromString": direct("num.fromString"),
  "num.toStringRadix": direct("text.fromIntRadix"),

  "math.floor": direct("math.floor"),
  "math.ceil": direct("math.ceil"),
  "math.round": direct("math.round"),
  "math.trunc": direct("math.trunc"),
  "math.sqrt": direct("math.sqrt"),
  "math.cbrt": direct("math.cbrt"),
  "math.sin": direct("math.sin"),
  "math.cos": direct("math.cos"),
  "math.tan": direct("math.tan"),
  "math.asin": direct("math.asin"),
  "math.acos": direct("math.acos"),
  "math.atan": direct("math.atan"),
  "math.atan2": direct("math.atan2"),
  "math.exp": direct("math.exp"),
  "math.log": direct("math.log"),
  "math.log2": direct("math.log2"),
  "math.log10": direct("math.log10"),
  "math.pow": direct("math.pow"),
  "math.hypot": direct("math.hypot"),
  "math.imul": imul,
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
