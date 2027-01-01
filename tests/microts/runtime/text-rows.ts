// Rows of the group text, the conversions to text, and the canonical text.

import * as std from "../../../framework/src/std-microts.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { DOUBLES, FLOATS, INDICES, RANDOM_DOUBLES, RANDOM_FLOATS, RANGE_INDICES, SPACES, TEXTS } from "./inputs.ts";
import { absent, bool, f32, f64, int, list, optional, str, Table } from "./row.ts";
import type { Value } from "./row.ts";

const MAX = 2147483647;

/** The operations with one index, and those with two. */
export function indexRow(table: Table, text: string, a: number, b: number): void {
  const s = str(text), code = text.charCodeAt(a);
  table.add("text.length", s, int(text.length));
  table.add("text.codePointCount", s, int(std.len(text)));
  table.add("text.codePoints", s, list(std.codePoints(text).map(int)));
  table.add("text.chars", s, list([...text].map(str)));
  table.add("text.at", s, int(a), optional(text.at(a), str));
  table.add("text.charAt", s, int(a), str(text.charAt(a)));
  // Outside the text the operation stops the program, which a row cannot state.
  if (!Number.isNaN(code)) table.add("text.charCodeAt", s, int(a), int(code));
  table.add("text.codePointAt", s, int(a), optional(text.codePointAt(a), int));
  table.add("text.slice", s, int(a), int(b), str(text.slice(a, b)));
  table.add("text.substring", s, int(a), int(b), str(text.substring(a, b)));
}

/** The searches for `pattern` from index `i`. */
export function patternRows(table: Table, text: string, pattern: string, i: number): void {
  const args = [str(text), str(pattern), int(i)] as const;
  table.add("text.indexOf", ...args, int(text.indexOf(pattern, i)));
  table.add("text.lastIndexOf", ...args, int(text.lastIndexOf(pattern, i)));
  table.add("text.includes", ...args, bool(text.includes(pattern, i)));
  table.add("text.startsWith", ...args, bool(text.startsWith(pattern, i)));
  table.add("text.endsWith", ...args, bool(text.endsWith(pattern, i)));
}

export function replaceRows(table: Table, text: string, pattern: string, replacement: string): void {
  const args = [str(text), str(pattern)] as const;
  table.add("text.split", ...args, list(text.split(pattern).map(str)));
  table.add("text.replace", ...args, str(replacement), str(text.replace(pattern, replacement)));
  table.add("text.replaceAll", ...args, str(replacement), str(text.replaceAll(pattern, replacement)));
}

export function caseRows(table: Table, text: string): void {
  table.add("text.toUpperCase", str(text), str(text.toUpperCase()));
  table.add("text.toLowerCase", str(text), str(text.toLowerCase()));
}

export function spaceRows(table: Table, text: string): void {
  table.add("text.trim", str(text), str(text.trim()));
  table.add("text.trimStart", str(text), str(text.trimStart()));
  table.add("text.trimEnd", str(text), str(text.trimEnd()));
}

function indexRows(table: Table): void {
  for (const text of TEXTS) {
    const s = str(text);
    table.add("text.length", s, int(text.length));
    table.add("text.codePointCount", s, int(std.len(text)));
    table.add("text.codePoints", s, list(std.codePoints(text).map(int)));
    table.add("text.chars", s, list([...text].map(str)));
    for (const i of INDICES) {
      const code = text.charCodeAt(i);
      table.add("text.at", s, int(i), optional(text.at(i), str));
      table.add("text.charAt", s, int(i), str(text.charAt(i)));
      if (!Number.isNaN(code)) table.add("text.charCodeAt", s, int(i), int(code));
      table.add("text.codePointAt", s, int(i), optional(text.codePointAt(i), int));
    }
    for (const a of RANGE_INDICES) for (const b of RANGE_INDICES) {
      table.add("text.slice", s, int(a), int(b), str(text.slice(a, b)));
      table.add("text.substring", s, int(a), int(b), str(text.substring(a, b)));
    }
  }
}

function searchRows(table: Table): void {
  const patterns = ["", "a", "b", "bc", "abc", "\u{1f600}", "\u{1f600}b", "\u{1f601}", "\u65e5", "\u200d", "abcabcabc"];
  for (const text of TEXTS) for (const pattern of patterns) {
    for (const i of [-1, 0, 1, 2, 4, MAX]) patternRows(table, text, pattern, i);
    table.add("text.split", str(text), str(pattern), list(text.split(pattern).map(str)));
    for (const replacement of ["", "-", "$$&", "<$`|$&|$'>", "$1$0$<a>$", "$`", "$'$&"]) {
      table.add("text.replace", str(text), str(pattern), str(replacement), str(text.replace(pattern, replacement)));
      table.add("text.replaceAll", str(text), str(pattern), str(replacement), str(text.replaceAll(pattern, replacement)));
    }
  }
  const ordered = [...TEXTS, "b", "B", "\ue000", "\uffff", "\ud7ff", "\u{10000}", "\u{10ffff}", "\ueeee", "a\uffff", "ab"];
  for (const a of ordered) for (const b of ordered) {
    table.add("text.compare", str(a), str(b), int(a < b ? -1 : a > b ? 1 : 0));
    table.add("text.eq", str(a), str(b), bool(a === b));
  }
}

const CASES: readonly string[] = [
  "abcxyzABCXYZ019@[`{", "\u00df\u1e9e", "\u0130I\u0131i", "\u0149\u01f0\u0390\u03b0", "\ufb00\ufb03", "\u01c5\u01c4\u01c6", "\u00b5\u00ff\u0178", "\u212a\u212b\u2126",
  "\u0391\u03a3", "\u0391\u03a3 \u03a3", "\u0391\u03a3\u0392", "\u03a3", "\u0391.\u03a3.", "\u0391\u0301\u03a3\u0301", "\u0436\u0416\u0451\u0401", "\u{10400}\u{10428}", "\u10d0\u1c90", "\u1f80\u1f88\u1fb3",
  "\u24d0\u24b6", "\uff41\uff21", "\u0345", "\u13a0\uab70",
];

function shapeRows(table: Table): void {
  const ascii = String.fromCharCode(...Array.from({ length: 128 }, (_, i) => i));
  for (const text of [...TEXTS, ...CASES, ascii]) caseRows(table, text);
  for (const text of [...TEXTS, ...SPACES.map((space) => `${space}${space}a${space}b${space}`), SPACES.join("")]) spaceRows(table, text);
  for (const text of TEXTS) {
    for (const length of [-1, 3, 6, 8, 17]) for (const filler of ["", " ", "ab", "\u{1f600}", "x\u{1f600}"]) {
      table.add("text.padStart", str(text), int(length), str(filler), str(text.padStart(length, filler)));
      table.add("text.padEnd", str(text), int(length), str(filler), str(text.padEnd(length, filler)));
    }
    for (const count of [0, 1, 3]) table.add("text.repeat", str(text), int(count), str(text.repeat(count)));
  }
  for (const code of [-2147483648, -1, 0, 65, 0xd7ff, 0xd800, 0xdc00, 0xdfff, 0xe000, 0xfffd, 0xffff, 0x10000, 0x10041, 0x1f600, 0x10ffff, 0x110000, MAX]) {
    table.add("text.fromCodePoint", int(code), str(std.fromCodePoint(code)));
    table.add("text.fromCharCode", int(code), str(String.fromCharCode(code)));
  }
}

export function textTable(): Table {
  const table = new Table();
  indexRows(table);
  searchRows(table);
  shapeRows(table);
  return table;
}

/**
 * The shortest decimal text that reads back as the same f32. Of several texts with that many
 * digits it is the closest to the value, and of two equally close ones the one with an even
 * last digit, as Number::toString chooses for a double.
 */
export function singleText(value: number): string {
  if (!Number.isFinite(value) || value === 0) return String(value);
  // Every f32 is an integer times 2^-149, and every candidate an integer times 10^-60.
  const scaled = BigInt(value * 2 ** 149) * 10n ** 60n;
  for (let digits = 1; digits <= 9; digits++) {
    const [mantissa = "", exponent = ""] = value.toExponential(digits - 1).replace(".", "").split("e");
    const power = Number(exponent) - digits + 1, nearest = BigInt(mantissa);
    const candidates = [nearest - 1n, nearest, nearest + 1n].flatMap((integer) => {
      const text = Number(`${integer}e${power}`), difference = integer * 10n ** BigInt(power + 60) * 2n ** 149n - scaled;
      return Math.fround(text) === value ? [{ text, distance: difference < 0n ? -difference : difference, odd: integer % 2n !== 0n }] : [];
    });
    const best = candidates.reduce<(typeof candidates)[number] | undefined>((a, b) => a === undefined || b.distance < a.distance || (b.distance === a.distance && a.odd) ? b : a, undefined);
    if (best !== undefined) return String(best.text);
  }
  throw new Error(`no nine-digit text for ${value}`);
}

const INTEGERS: readonly (number | bigint)[] = [
  0, 1, -1, 9, 10, -10, 99, 127, -128, 255, 32767, -32768, 65535, MAX, -2147483648, 4294967295, 4294967296n, -4294967297n,
  9223372036854775807n, -9223372036854775808n, 18446744073709551615n,
];

interface Sample {
  readonly value: Value;
  readonly js: unknown;
}
const sample = (value: Value, js: unknown): Sample => ({ value, js });

/** Values of the types the Rust test reads back: arrays of one scalar type, possibly absent or nested. */
const AGGREGATES: readonly Sample[] = [
  sample(absent, undefined), sample(bool(true), true), sample(bool(false), false), sample(str("a b"), "a b"),
  sample(list([]), []), sample(list([int(1), int(2)]), [1, 2]), sample(list([f64(0.1), f64(-0), f64(NaN), f64(1e21)]), [0.1, -0, NaN, 1e21]),
  sample(list([str("a"), str(""), str("c,d")]), ["a", "", "c,d"]), sample(list([int(1), absent, int(3)]), [1, undefined, 3]), sample(list([absent]), [undefined]),
  sample(list([list([int(1), int(2)]), list([]), list([int(3)])]), [[1, 2], [], [3]]), sample(list([bool(true), bool(false)]), [true, false]),
];

export function formatTable(): Table {
  const table = new Table();
  for (const value of INTEGERS) table.add("text.format", int(value), str(String(value)));
  for (const value of [...DOUBLES, ...RANDOM_DOUBLES]) table.add("text.format", f64(value), str(String(value)));
  for (const value of [...FLOATS, ...RANDOM_FLOATS]) table.add("text.format", f32(value), str(singleText(value)));
  for (const value of INTEGERS) for (const radix of [2, 3, 8, 10, 11, 16, 32, 35, 36]) table.add("text.fromIntRadix", int(value), int(radix), str(value.toString(radix)));
  for (let digit = 0; digit < 36; digit++) table.add("text.fromIntRadix", int(digit), int(36), str(digit.toString(36)));
  for (const { value, js } of AGGREGATES) table.add("text.format", value, str(`${js}`));
  for (const value of [...DOUBLES, ...RANDOM_DOUBLES.slice(0, 48)]) for (const digits of [0, 1, 2, 3, 7, 20, 100])
    table.add("text.toFixed", f64(value), int(digits), str(value.toFixed(digits)));
  for (const value of [...FLOATS, ...RANDOM_FLOATS.slice(0, 24)]) for (const digits of [0, 2, 9]) table.add("text.toFixed", f32(value), int(digits), str(value.toFixed(digits)));
  return table;
}

/** The canonical text of the guest side, so the rows compare the two implementations of the format. */
export function canonTable(): Table {
  const table = new Table();
  for (const value of INTEGERS) table.add("canon", int(value), str(String(value)));
  for (const value of DOUBLES) table.add("canon", f64(value), str(canon(value)));
  for (const value of FLOATS) table.add("canon", f32(value), str(canon(value)));
  const controls = String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i));
  for (const text of [...TEXTS, controls, "\"\\/", "\u007f\u0080\u2028\u2029"]) table.add("canon", str(text), str(canon(text)));
  for (const { value, js } of AGGREGATES) table.add("canon", value, str(canon(js)));
  // The Rust test builds the objects of these rows itself, from the number in the first argument.
  const objects: readonly object[] = [
    { b: 1, a: "x", list: [1, 2], nested: { z: true, y: undefined } },
    { kind: "circle", radius: 1.5, center: { y: -0, x: NaN } },
    { "\uffff": 1, "\u{1f600}": 2, "a-b": 3, a10: 4, a9: 5, A: 6 },
    {},
    // Without quotes these two would have one text.
    { "a:1,b": 2 },
    { a: 1, b: 2 },
    { "": 1, "2x": 2, $: 3, _1: 4, "\n\u0001": 5, "a b": 6, "é": 7, "\"": 8, x$9_Z: 9 },
  ];
  for (const [index, object] of objects.entries()) table.add("canon.object", int(index), str(canon(object)));
  return table;
}
