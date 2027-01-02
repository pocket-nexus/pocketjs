// The keys of the sequences of coll-sequence.ts: pools of a few keys with the edge cases of a
// key type, so that operations meet the same key often.

import { unreachable } from "../../../microts/compiler/support/assert.ts";
import type { KeyValue, Shape } from "./coll-guest.ts";

/** Random choices from a 32-bit state (mulberry32). Equal seeds give equal sequences. */
export class Choices {
  #state: number;
  constructor(seed: number) {
    // Neighbouring seeds start far apart.
    this.#state = Math.imul(seed, 0x9e3779b1) >>> 0;
  }
  /** An integer in `0..limit`. */
  below(limit: number): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let z = this.#state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) % limit;
  }
  /** True in `percent` of 100 cases. */
  chance(percent: number): boolean {
    return this.below(100) < percent;
  }
  pick<T>(items: readonly [T, ...T[]]): T {
    const item = items[this.below(items.length)];
    // An item can be null.
    return item === undefined ? items[0] : item;
  }
  shuffled<T>(items: readonly T[]): T[] {
    const out: T[] = [];
    for (const item of items) out.splice(this.below(out.length + 1), 0, item);
    return out;
  }
}

/**
 * The Rust key type a sequence runs on: the type of the same name, `String` for "str", and `u32` for
 * the identities "id". "str?" and "f64?" are keys that can be `null`, an `Option`. "single" is a key
 * declared `f32` whose value the author wrote with few digits: this engine holds the double of the
 * digits, and the text of both is the digits.
 */
export type KeyKind =
  | "str" | "str?" | "f64" | "f64?" | "f32" | "single" | "i8" | "i16" | "i32" | "i64" | "u8" | "u16" | "u32" | "u64" | "bool" | "id";

export const KEY_KINDS = {
  map: ["str", "str", "str?", "f64", "f64", "f64?", "f32", "i32", "i64", "u8", "u64", "bool", "id"],
  set: ["str", "str", "str?", "f64", "f64", "f64?", "f32", "i32", "i64", "u8", "u64", "bool", "id"],
  record: ["str", "str", "str", "str", "str", "f64", "f64", "single", "single", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u32", "u64"],
} as const satisfies Record<Shape, readonly [KeyKind, ...KeyKind[]]>;

/** The key types that do not hold every number. */
const NARROW: ReadonlySet<KeyKind> = new Set<KeyKind>(["f32", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64"]);
export function isNarrow(kind: KeyKind): boolean {
  return NARROW.has(kind);
}

const LONG = "a key that is longer than one word of every target and then some more";

const TEXTS: readonly string[] = [
  "", " ", "a", "b", "c", "aa", "ab", "key", "Key", "name", "n\u00e9", "\u65e5\u672c", "\u{1f600}", "\ufffd",
  `${LONG}1`, `${LONG}2`, `${LONG}`, `1${LONG}`, `2${LONG}`, "same-a", "same-b", "tame-a",
  "length", "toString ", "hasOwnProperty ",
];

/** Texts around the definition of an array index. */
const NUMERIC_TEXTS: readonly string[] = [
  "0", "1", "2", "3", "7", "9", "10", "11", "99", "100", "255", "1000", "65535", "65536", "2147483647", "2147483648",
  "4294967293", "4294967294", "4294967295", "4294967296", "9999999999", "10000000000", "42949672940",
  "01", "00", "-0", "-1", "+1", "1.0", "1.5", "1e3", "1e+21", "NaN", "Infinity", "-Infinity", " 1", "1 ", "0x1",
  "9007199254740993",
  // Longer than an array index. The value of the second is 1 modulo 2^64.
  "18446744073709551615", "18446744073709551617", "99999999999999999999999999999999999999", "0000000000000000000000000000001",
];

const NUMBERS: readonly number[] = [
  0, -0, NaN, Infinity, -Infinity, 1, 2, 3, 7, 9, 10, 99, 100, -1, -2, 0.5, 1.5, -1.5, 0.1, 255, 256, 65535, 65536,
  2147483647, 2147483648, -2147483648, 4294967293, 4294967294, 4294967295, 4294967296, 4294967294.5,
  2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, -(2 ** 53), 1e20, 1e21, 1.5e300, Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE,
  1e-6, 1e-7, 123456789.125, Number.EPSILON, 1 + Number.EPSILON,
];

const INTEGERS: readonly number[] = [0, 1, 2, 3, 5, 8, 10, 11, 99, 100, -1, -2, -100, 255, 256, 65536, 2147483647, 2147483646, -2147483648, -2147483647];

/** Whole numbers around the end of the array indices and of the exact doubles. */
const WIDE: readonly number[] = [4294967293, 4294967294, 4294967295, 4294967296, 4294967297, 2 ** 53 - 2, 2 ** 53 - 1, 2 ** 53];

/** At most six digits, which a single keeps. The last array index among them is 4294960000. */
const SINGLES: readonly number[] = [
  0, -0, NaN, Infinity, -Infinity, 1, 2, 3, 10, 100, 65536, -1, -2, 0.1, 0.2, 0.3, 0.7, 1.1, 1.5, -0.1, 3.14159, 1e-6, 1e-7, 1e-38,
  4294960000, 4294970000, 4300000000, 1e20, 1e21, 3.4e38, -3.4e38,
];

/** Every key of a kind, in an order without meaning. */
function universe(kind: KeyKind, choices: Choices): KeyValue[] {
  switch (kind) {
    // The numeric texts and the special numbers occur twice, so that a pool of a few keys has several of them.
    case "str": return [...TEXTS, ...NUMERIC_TEXTS, ...NUMERIC_TEXTS, ...Array.from({ length: 40 }, () => `k${choices.below(1000)}`), ...Array.from({ length: 30 }, () => String(choices.below(300)))];
    case "f64": return [...NUMBERS, ...NUMBERS, ...Array.from({ length: 50 }, () => choices.below(400)), ...Array.from({ length: 20 }, () => choices.below(4000) / 8 - 250)];
    case "f32": return [...NUMBERS, ...Array.from({ length: 50 }, () => choices.below(400) / 10)].map(Math.fround);
    case "str?": return [null, ...universe("str", choices)];
    case "f64?": return [null, ...universe("f64", choices)];
    case "single": return [...SINGLES, ...SINGLES, ...SINGLES, ...Array.from({ length: 20 }, () => choices.below(400) / 10)];
    case "i8": return Array.from({ length: 256 }, (_, i) => i - 128);
    case "i16": return [-32768, 32767, ...Array.from({ length: 80 }, () => choices.below(600) - 300)];
    case "i32": return [...INTEGERS, ...Array.from({ length: 60 }, () => choices.below(600) - 100)];
    case "i64": return [...INTEGERS, ...WIDE, ...WIDE.map((value) => -value), ...Array.from({ length: 40 }, () => choices.below(600) - 100)];
    case "u8": return Array.from({ length: 256 }, (_, i) => i);
    case "u16": return [65534, 65535, ...Array.from({ length: 80 }, () => choices.below(600))];
    case "u32": return [0, 0, 1, ...WIDE.slice(0, 3), ...WIDE.slice(0, 3), ...WIDE.slice(0, 3), ...Array.from({ length: 30 }, () => choices.below(600))];
    case "u64": return [...WIDE, ...WIDE, ...Array.from({ length: 50 }, () => choices.below(600))];
    case "bool": return [false, true];
    case "id": return Array.from({ length: 100 }, (_, id) => ({ id }));
    default: return unreachable(kind);
  }
}

/**
 * Distinct keys (by `Object.is`). A pool with -0 has 0, the key a collection stores for it, and a
 * pool of keys that can be null has null.
 */
export function keyPool(kind: KeyKind, size: number, choices: Choices): readonly [KeyValue, ...KeyValue[]] {
  const [first = "", ...rest] = choices.shuffled(universe(kind, choices));
  const pool: [KeyValue, ...KeyValue[]] = [first];
  for (const key of rest) {
    if (pool.length >= size) break;
    if (!pool.some((other) => Object.is(other, key))) pool.push(key);
  }
  if (pool.some((key) => Object.is(key, -0)) && !pool.some((key) => Object.is(key, 0))) pool.push(0);
  if ((kind === "str?" || kind === "f64?") && !pool.includes(null)) pool.push(null);
  return pool;
}

/** Arguments of a lookup that a table of a narrow number type cannot hold, and some that it can. */
export const LOOKUPS: readonly [number, ...number[]] = [
  0, -0, 0.5, 1.5, NaN, Infinity, -Infinity, 1, 2, 3, 255, 256, 300, -1, 2147483647, 2147483648, 4294967295, -2147483649, 1e21, 0.1, 99, 100,
  4294967296, 16777217, 1e39, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), 4294967294.5, 2 ** 63, -(2 ** 63), 2 ** 64, -32768, 65535,
];

export function numberText(value: number): string {
  return Object.is(value, -0) ? "-0" : String(value);
}

/** The key in the file: text with every character outside letters, digits and a few marks as `\u{hex}`, and `?` for null. */
export function keyText(key: KeyValue): string {
  if (key === null) return "?";
  switch (typeof key) {
    case "string": return [...key].map((c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "-" || c === "+" || c === "." ? c : `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`).join("");
    case "number": return numberText(key);
    case "boolean": return String(key);
    default: return String(key.id);
  }
}
