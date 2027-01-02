// Strings. Each intrinsic is one runtime operation; positions count UTF-16 code units. An
// omitted position has the value JavaScript gives it: 0 for a start, the largest `i32` for an
// end.

import { rv } from "../mir/construct.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import { lowerExpr } from "./expr.ts";
import { argAt, direct, end, rtValue } from "./intrinsics-args.ts";
import type { FnCx } from "./context.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";

const fromStart = (cx: FnCx) => [cx.f.i32(0)];
const toEnd = (cx: FnCx) => [end(cx)];
const space = (cx: FnCx) => [cx.f.str(" ")];

/** A code unit is the low 16 bits of the number, so a wider integer is cut and not clamped. */
const fromCharCode: IntrinsicLowering = (cx, expr) => {
  const { i32 } = cx.shared.types;
  const code = lowerExpr(cx, argAt(expr, 0));
  if (code.kind === "const" && code.value.kind !== "int") return bug("a character code is an integer");
  return rtValue(cx, "text.fromCharCode", [operandType(code) === i32 ? code : cx.temp(i32, rv.cast(code, i32))], cx.ty(expr));
};

export const TEXT = {
  "str.codePointCount": direct("text.codePointCount"),
  "str.length": direct("text.length"),
  "str.at": direct("text.at"),
  "str.charAt": direct("text.charAt"),
  "str.charCodeAt": direct("text.charCodeAt"),
  "str.codePointAt": direct("text.codePointAt"),
  "str.slice": direct("text.slice", toEnd),
  "str.substring": direct("text.substring", toEnd),
  "str.indexOf": direct("text.indexOf", fromStart),
  "str.lastIndexOf": direct("text.lastIndexOf", toEnd),
  "str.includes": direct("text.includes", fromStart),
  "str.startsWith": direct("text.startsWith", fromStart),
  "str.endsWith": direct("text.endsWith", toEnd),
  "str.toUpperCase": direct("text.toUpperCase"),
  "str.toLowerCase": direct("text.toLowerCase"),
  "str.trim": direct("text.trim"),
  "str.trimStart": direct("text.trimStart"),
  "str.trimEnd": direct("text.trimEnd"),
  "str.padStart": direct("text.padStart", space),
  "str.padEnd": direct("text.padEnd", space),
  "str.repeat": direct("text.repeat"),
  "str.split": direct("text.split"),
  "str.replace": direct("text.replace"),
  "str.replaceAll": direct("text.replaceAll"),
  "str.codePoints": direct("text.codePoints"),
  "str.fromCodePoint": direct("text.fromCodePoint"),
  "str.fromCharCode": fromCharCode,
  "str.chars": direct("text.chars"),
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
