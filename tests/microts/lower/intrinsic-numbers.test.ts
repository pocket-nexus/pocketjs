// Numbers and mathematics. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call, lower } from "./intrinsic-kit.ts";

/** Every call of a function of one or more parameters with these arguments. */
function each(fn: string, ...args: readonly (string | readonly string[])[]): readonly Call[] {
  return args.map((given): Call => [fn, ...(typeof given === "string" ? [given] : given)]);
}

const FLOATS = ["0", "1.5", "-1.5", "2.5", "-2.5", "0.49999999999999994", "3e9", "-3e9", "NaN", "Infinity", "-Infinity"];

test("conversions between numeric types", () => {
  agree(
    `
    export function toI32(x: f64): i32 { return i32(x); }
    export function toU8(x: f64): u8 { return u8(x); }
    export function toF32(x: f64): f32 { return f32(x); }
    export function wrapI8(x: i32): i8 { return i8(x); }
    export function wrapU32(x: i32): u32 { return u32(x); }
    export function same(x: i32): i32 { return i32(x); }
    `,
    [
      ...FLOATS.filter((x) => !x.includes("3e9")).flatMap((x): readonly Call[] => [["toI32", x], ["toU8", x], ["toF32", x]]),
      ...["0", "127", "128", "255", "256", "-1", "-129"].flatMap((x): readonly Call[] => [["wrapI8", x], ["wrapU32", x], ["same", x]]),
    ],
  );
});

test("a float outside the range of an integer type becomes the nearest value of the type", () => {
  // The rule of `num.cast`. The guest's `i32(3e9)` wraps.
  const { call } = lower(`export function toI32(x: f64): i32 { return i32(x); } export function toU8(x: f64): u8 { return u8(x); }`);
  expect([call("toI32", "3e9"), call("toI32", "-3e9"), call("toU8", "3e9"), call("toU8", "-3e9")]).toEqual(["2147483647", "-2147483648", "255", "0"]);
});

test("rounding to an integer saturates", () => {
  agree(
    `
    export function down(x: f64): i32 { return floor(x); }
    export function up(x: f64): i32 { return ceil(x); }
    export function near(x: f64): i32 { return round(x); }
    export function cut(x: f64): i32 { return trunc(x); }
    `,
    ["down", "up", "near", "cut"].flatMap((fn) => each(fn, ...FLOATS)),
  );
});

test("integer arithmetic of std", () => {
  agree(
    `
    export function quotient(a: i32, b: i32): i32 { return idiv(a, b); }
    export function remainder(a: i32, b: i32): i32 { return imod(a, b); }
    export function low(a: i32, b: i32): i32 { return min(a, b); }
    export function high(a: f64, b: f64): f64 { return max(a, b); }
    export function size(a: i32): i32 { return abs(a); }
    export function within(a: i32, b: i32, c: i32): i32 { return clamp(a, b, c); }
    export function product(a: i32, b: i32): i32 { return Math.imul(a, b); }
    `,
    [
      ...["quotient", "remainder", "low", "product"].flatMap((fn) => each(fn, ["7", "2"], ["-7", "2"], ["7", "-2"], ["7", "0"], ["0", "5"], ["65537", "65537"])),
      ...each("high", ["1", "2"], ["NaN", "2"], ["2", "NaN"], ["-Infinity", "0.5"]),
      ...each("size", "5", "-5", "0"),
      ...each("within", ["5", "0", "3"], ["-5", "0", "3"], ["2", "0", "3"]),
    ],
  );
});

test("Math and the classification of floats", () => {
  const names = ["floor", "ceil", "round", "trunc", "sqrt", "cbrt", "sin", "cos", "tan", "asin", "acos", "atan", "exp", "log", "log2", "log10", "sign", "abs"];
  const source = [
    ...names.map((name) => `export function m_${name}(x: f64): f64 { return Math.${name}(x); }`),
    `export function m_atan2(x: f64, y: f64): f64 { return Math.atan2(x, y); }`,
    `export function m_pow(x: f64, y: f64): f64 { return Math.pow(x, y); }`,
    `export function m_hypot(x: f64, y: f64): f64 { return Math.hypot(x, y); }`,
    `export function nan(x: f64): boolean { return Number.isNaN(x); }`,
    `export function finite(x: f64): boolean { return Number.isFinite(x); }`,
    `export function whole(x: f64): boolean { return Number.isInteger(x); }`,
  ].join("\n");
  agree(source, [
    ...[...names.map((name) => `m_${name}`), "nan", "finite", "whole"].flatMap((fn) => each(fn, ...FLOATS, "0.5", "4", "8", "1")),
    ...["m_atan2", "m_pow", "m_hypot"].flatMap((fn) => each(fn, ["3", "4"], ["-1", "0"], ["0", "-1"], ["2", "0.5"], ["NaN", "0"], ["1", "Infinity"])),
  ]);
});

test("numbers from and to text", () => {
  const texts = ['""', '" 12 "', '"12px"', '"0x1f"', '"-7.5e2"', '"abc"', '"1e400"', '".5"', '"+3"', '"Infinity"'];
  agree(
    `
    export function digits(x: f64, n: i32): string { return x.toFixed(n); }
    export function std(x: f64, n: i32): string { return fixed(x, n); }
    export function hex(x: i32, r: i32): string { return x.toString(r); }
    export function int(t: string): f64 { return parseInt(t); }
    export function intIn(t: string, r: i32): f64 { return parseInt(t, r); }
    export function float(t: string): f64 { return parseFloat(t); }
    export function number(t: string): f64 { return Number(t); }
    `,
    [
      ...["digits", "std"].flatMap((fn) => each(fn, ["1.005", "2"], ["-0.5", "0"], ["1234.5678", "3"], ["NaN", "2"], ["1e21", "2"])),
      ...each("hex", ["255", "16"], ["-255", "2"], ["35", "36"], ["5", "1"], ["5", "37"]),
      ...["int", "float", "number"].flatMap((fn) => each(fn, ...texts)),
      ...each("intIn", ['"ff"', "16"], ['"101"', "2"], ['"9"', "8"], ['"0x10"', "16"]),
    ],
  );
});

test("a conversion to the type the value has needs no code", () => {
  const { text } = lower(`export function same(x: i32): i32 { return i32(x); }`);
  expect(text).not.toContain("cast");
});
