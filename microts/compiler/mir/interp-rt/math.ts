// math.*: the functions of `Math` on floats. The result is rounded to the type. The last
// digits of the functions after `sqrt` are the engine's; those of the runtime crate can
// differ by one representable value, and by three for `tan`.

import { roundFloat } from "../interp-num.ts";
import { expectNumeric } from "../interp-value.ts";
import { arg, pure, type RtImpl } from "./op.ts";

const unary = (fn: (x: number) => number): RtImpl =>
  pure((args, use) => roundFloat(fn(Number(expectNumeric(arg(args, 0)))), use.types.get(use.ty)));

const binary = (fn: (x: number, y: number) => number): RtImpl =>
  pure((args, use) => roundFloat(fn(Number(expectNumeric(arg(args, 0))), Number(expectNumeric(arg(args, 1)))), use.types.get(use.ty)));

export const MATH = {
  "math.floor": unary(Math.floor),
  "math.ceil": unary(Math.ceil),
  "math.round": unary(Math.round),
  "math.trunc": unary(Math.trunc),
  "math.sqrt": unary(Math.sqrt),
  "math.cbrt": unary(Math.cbrt),
  "math.sin": unary(Math.sin),
  "math.cos": unary(Math.cos),
  "math.tan": unary(Math.tan),
  "math.asin": unary(Math.asin),
  "math.acos": unary(Math.acos),
  "math.atan": unary(Math.atan),
  "math.atan2": binary(Math.atan2),
  "math.exp": unary(Math.exp),
  "math.log": unary(Math.log),
  "math.log2": unary(Math.log2),
  "math.log10": unary(Math.log10),
  "math.pow": binary(Math.pow),
  "math.hypot": binary(Math.hypot),
} as const;
