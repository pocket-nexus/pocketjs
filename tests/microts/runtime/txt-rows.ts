// The committed lines: each operation over a grid of operands.

import { DOUBLES, FLOATS, SPACES } from "./inputs.ts";
import { OPS, run } from "./txt-ops.ts";
import type { Op } from "./txt-ops.ts";
import { encode, encodeOperand, number, text } from "./txt-row.ts";

const LAST = 2147483647;

/** Texts with every place of a half: alone, at either end, in the middle, and in the wrong order. */
const TEXTS: readonly string[] = [
  "", "a", "abcabc", "Hello, World", "h\u00e9llo \u00df", "e\u0301a", "\u{1f600}", "a\u{1f600}b\u{1f600}", "\ud83d", "\ude00", "\ude00\ud83d", "\ud83dab", "ab\ud83d",
  "a\ude00b\ud83dc", "\ud83d\ud83d\ude00\ude00", "\u65e5\u672c\u8a9e\u65e5", "\ufffdx\uffff\ue000", "  \tpad\n ", "\u3000\u4e2d \ufeff", "$&x$",
];
const PATTERNS: readonly string[] = ["", "a", "bc", "abcabcabc", "\u{1f600}", "\ud83d", "\ude00", "\u{1f600}b", "\u65e5", "l"];
const REPLACEMENTS: readonly string[] = ["", "$$&", "<$`|$&|$'>", "$1$0$<a>$", "$'\ude00$", "\ud83d"];
const FILLERS: readonly string[] = ["", "ab", "\u{1f600}", "x\ud83d"];
const INDICES: readonly number[] = [-LAST - 1, -3, -1, 0, 1, 2, 3, 5, LAST];
const BOUNDS: readonly number[] = [-LAST - 1, -1, 0, 1, 3, LAST];
/** Values of a `number`: only `s[i]` tells a fraction from the integer below it. */
const FRACTIONS: readonly number[] = [-Infinity, -1.5, -0.5, -0, 0.5, 1.5, 2.9999999, 4294967297, Infinity, NaN];

/** Counts of `repeat`, and the lengths of a padding. A text without units repeats any finite number of times. */
const COUNTS: readonly number[] = [-0.5, -0, 2.9999999, NaN];
const LENGTHS: readonly number[] = [-Infinity, -0.5, 8.9, NaN];

/** One-to-many mappings, letters that depend on their context, and letters without the other case. */
const CASES: readonly string[] = [
  "abcxyzABCXYZ019@[`{", "\u00df\u1e9e", "\u0130I\u0131i", "\u0149\u01f0\u0390\u03b0", "\ufb00\ufb03", "\u01c4\u01c5\u01c6", "\u00b5\u00ff\u0178", "\u212a\u212b\u2126",
  "\u0391\u03a3", "\u0391\u03a3 \u03a3", "\u0391\u03a3\u0392", "\u03a3", "\u0391.\u03a3.", "\u0391\u0301\u03a3\u0301", "\u0391\u03a3\ud83d\u0392", "\u0391\ude00\u03a3", "a\u03a3\ud83d",
  "\u0436\u0416\u0451\u0401", "\u{10400}\u{10428}", "\ud801", "a\udc00B", "\u10d0\u1c90", "\u1f80\u1f88\u1fb3", "\u24d0\u24b6", "\uff41\uff21", "\u0345", "\u13a0\uab70", "\u4e2dA\u6587z",
];
const NUMERALS: readonly string[] = [
  "", " ", "12", "-12.5e3", "+.5", "0x1F", "0b101", "0o17", "12px", "1_000", "Infinity", "-Infinityx", "e5", "1e400", "0.1000000000000000055511151231257827021181583404541015625", "z9",
  "9".repeat(60), "\u0661", "1\u0661", "1\ud83d",
];
const ORDERED: readonly string[] = ["ab", "b", "B", "\ue000", "\uffff", "\ud7ff", "\u{10000}", "\u{10ffff}", "a\uffff"];

export function line(op: Op, texts: readonly string[], numbers: readonly number[]): string {
  const [a = "", b = "", c = ""] = texts, [i = 0, j = 0] = numbers;
  return [op, ...texts.map((value) => encodeOperand(text(value))), ...numbers.map((value) => encode(number(value))), encode(run(op, a, b, c, i, j))].join("\t");
}

function* indexLines(): Generator<string> {
  for (const value of TEXTS) {
    for (const op of ["length", "chars", "codePoints", "codePointCount", "utf8"] as const) yield line(op, [value], []);
    for (const i of [...INDICES, ...FRACTIONS]) for (const op of ["at", "charAt", "charCodeAt", "codePointAt", "index"] as const) yield line(op, [value], [i]);
    for (const a of BOUNDS) for (const b of BOUNDS) for (const op of ["slice", "substring"] as const) yield line(op, [value], [a, b]);
  }
}

function* searchLines(): Generator<string> {
  for (const value of TEXTS) for (const pattern of PATTERNS) {
    for (const i of [-1, 0, 2, LAST]) for (const op of ["indexOf", "lastIndexOf", "includes", "startsWith", "endsWith"] as const) yield line(op, [value, pattern], [i]);
    yield line("split", [value, pattern], []);
    const replacements = pattern.length < 2 ? REPLACEMENTS : REPLACEMENTS.slice(2, 3);
    for (const replacement of replacements) for (const op of ["replace", "replaceAll"] as const) yield line(op, [value, pattern, replacement], []);
  }
  const ordered = [...TEXTS, ...ORDERED];
  for (const a of ordered) for (const b of ordered) yield line("order", [a, b], []);
}

/** Each operation converts a `number` by its own rule: NaN is the end of the text for `lastIndexOf` and 0 for the others. */
function* numberPositionLines(): Generator<string> {
  for (const value of ["abcabc", "a\u{1f600}b\u{1f600}"]) {
    for (const i of FRACTIONS) {
      for (const pattern of ["", "a", "\u{1f600}"]) for (const op of ["indexOf", "lastIndexOf", "includes", "startsWith", "endsWith"] as const) yield line(op, [value, pattern], [i]);
      for (const op of ["slice", "substring"] as const) for (const bounds of [[i, LAST], [1, i]]) yield line(op, [value], bounds);
    }
    for (const count of COUNTS) yield line("repeat", [value], [count]);
    for (const length of LENGTHS) for (const op of ["padStart", "padEnd"] as const) yield line(op, [value, "x\ud83d"], [length]);
    for (const op of ["padStart", "padEnd"] as const) yield line(op, [value, ""], [Infinity]);
  }
  for (const count of [4294967297, 2 ** 40, 1e300]) yield line("repeat", [""], [count]);
}

function* shapeLines(): Generator<string> {
  const ascii = String.fromCharCode(...Array.from({ length: 128 }, (_, i) => i));
  for (const value of [...TEXTS, ...CASES, ascii]) for (const op of ["toUpperCase", "toLowerCase"] as const) yield line(op, [value], []);
  for (const value of [...TEXTS, ...SPACES.map((space) => `${space}a${space}b${space}`), SPACES.join("")]) for (const op of ["trim", "trimStart", "trimEnd"] as const) yield line(op, [value], []);
  for (const value of TEXTS) {
    for (const length of [-1, 3, 8]) for (const filler of FILLERS) for (const op of ["padStart", "padEnd"] as const) yield line(op, [value, filler], [length]);
    for (const count of [0, 1, 3]) yield line("repeat", [value], [count]);
    for (const count of [1, 40, 1000]) yield line("grow", [value], [count]);
    for (const other of ["", "b", "\ude00", "\u4e2d"]) {
      for (const op of ["format", "append", "line"] as const) yield line(op, [value, other], [-12]);
      yield line("concat", [value, other], []);
      yield line("join", [value, other, other], []);
    }
  }
}

function* numberLines(): Generator<string> {
  for (const numeral of NUMERALS) for (const value of [numeral, `\u3000${numeral} `, `${numeral}\u4e2d`]) {
    for (const op of ["parseFloat", "number"] as const) yield line(op, [value], []);
    for (const radix of [0, 10, 16, 36]) yield line("parseInt", [value], [radix]);
  }
  for (const value of DOUBLES) yield line("digits", [], [value]);
  for (const value of FLOATS.slice(0, 40)) yield line("toFixed", [], [value, 2]);
  for (const value of [0, 1, -255, LAST, -LAST - 1]) for (const radix of [2, 16, 36]) yield line("toRadix", [], [value, radix]);
  for (const code of [-LAST - 1, -1, 0, 65, 0x7f, 0x80, 0xd7ff, 0xd800, 0xdc00, 0xdfff, 0xe000, 0xfffd, 0xffff, 0x10000, 0x10041, 0x1f600, 0x10ffff, 0x110000, LAST])
    for (const op of ["fromCharCode", "fromCodePoint"] as const) yield line(op, [], [code]);
}

export function gridLines(): string[] {
  return [...indexLines(), ...searchLines(), ...numberPositionLines(), ...shapeLines(), ...numberLines()];
}

/**
 * Case mapping and white space of every code point, and the sigma beside it, for a comparison of
 * the Unicode versions of the two sides.
 */
export function* characterLines(): Generator<string> {
  for (let code = 0; code <= 0x10ffff; code++) {
    const character = String.fromCodePoint(code);
    yield line("toUpperCase", [character], []);
    yield line("toLowerCase", [character], []);
    if (code < 0x10000) yield line("trim", [`${character}a${character}`], []);
    if (code < 0x1f000) for (const context of [`a\u03a3${character}`, `a\u03a3${character}a`, `${character}\u03a3`]) yield line("toLowerCase", [context], []);
  }
}

/** The operations, each once. */
export const ALL_OPS: readonly Op[] = [...OPS.none, ...OPS.one, ...OPS.two, ...OPS.three];
