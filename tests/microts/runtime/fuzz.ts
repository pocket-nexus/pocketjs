// Writes seeded random rows in the format of the committed fixtures:
//   bun tests/microts/runtime/fuzz.ts <seed> <count> <directory>
//   MICROTS_FUZZ_DIR=<directory> cargo test -p microts-next --features canon
// The Rust tests read each file of the directory after the committed fixture of the same
// name. The files are large and are not committed; a defect they find becomes a row of the
// grid in inputs.ts, num-rows.ts, text-rows.ts or seq-rows.ts.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as std from "../../../framework/src/std-microts.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { APPROXIMATE } from "./generate.ts";
import { doubleFromBits, floatFromBits, words } from "./inputs.ts";
import { approximateRows, exactRows, integerOperandRows, numberFromText, parseInteger } from "./num-rows.ts";
import { absent, bool, f32, f64, int, list, optional, str, Table } from "./row.ts";
import type { Value } from "./row.ts";
import { copyRectRows, lengthRows, rangeRows, searchRows, spliceRow } from "./seq-rows.ts";
import { caseRows, indexRow, patternRows, replaceRows, singleText, spaceRows } from "./text-rows.ts";

/** Random choices. Each block of words is seeded with the last word of the block before. */
class Random {
  #words: bigint[];

  constructor(seed: bigint) {
    this.#words = words(seed, 4096);
  }
  word(): bigint {
    const word = this.#words.pop() ?? 0n;
    if (this.#words.length === 0) this.#words = words(word, 4096);
    return word;
  }
  /** An integer in `low..=high`. */
  int(low: number, high: number): number {
    return low + Number(this.word() % BigInt(high - low + 1));
  }
  pick<T>(items: readonly [T, ...T[]]): T {
    return items[this.int(0, items.length - 1)] ?? items[0];
  }
  list<T>(max: number, item: () => T): T[] {
    return Array.from({ length: this.int(0, max) }, item);
  }
}

function double(random: Random): number {
  switch (random.int(0, 4)) {
    case 0: return doubleFromBits(random.word());
    // A decimal with few digits.
    case 1: return random.int(-99999999, 99999999) / 10 ** random.int(0, 12);
    // A binary fraction, where toFixed meets exact halves.
    case 2: return random.int(-99999999, 99999999) / 2 ** random.int(0, 24);
    // An integer of any magnitude.
    case 3: return Number(random.word() >> BigInt(random.int(0, 63))) * 2 ** random.int(0, 20);
    default: return doubleFromBits((random.word() & ~(0x7ffn << 52n)) | (BigInt(1023 + random.int(-40, 72)) << 52n));
  }
}

function single(random: Random): number {
  return random.int(0, 2) === 0 ? floatFromBits(random.int(0, 0xffffffff)) : Math.fround(double(random));
}

/** Combining marks, both cases, every white space class, surrogate pairs and their neighbours in code unit order. */
const ALPHABET = [
  "a", "b", "A", "a", "b", "\u00df", "\u0130", "\u03a3", "\u03c3", "\u03b1", "\u0301", "\u0345", "\u00b7", ".", "'",
  "\u{1f600}", "\u{1f601}", "\u{1f600}", "\u{10400}", "\u{10ffff}", "\u{10000}", "\ud7ff", "\ue000", "\ufffd", "\uffff",
  " ", "\t", "\u00a0", "\u0085", "\ufeff", "\u2028", "\u200d", "$", "$", "&", "`", "1", "\u65e5",
] as const;

const text = (random: Random, max: number): string => random.list(max, () => random.pick(ALPHABET)).join("");

/** Mostly near the bounds of a short sequence. */
const index = (random: Random): number => random.int(0, 19) === 0 ? random.pick([-2147483648, 2147483647, 2147483646, -2147483647, 1000]) : random.int(-14, 14);

/** A substring that starts and ends at character boundaries, or an unrelated text. */
function pattern(random: Random, value: string): string {
  if (random.int(0, 3) === 0) return text(random, 3);
  const characters = [...value], start = random.int(0, characters.length);
  return characters.slice(start, start + random.int(0, 3)).join("");
}

function numberText(random: Random): string {
  const part = (): string => random.pick(["", " ", "\u00a0", "+", "-", ".", "e", "E", "0x", "0X", "0o", "0b", "0", "00", "Infinity", "_", "x", "z", String(random.int(0, 9999)), String(random.word())]);
  return Array.from({ length: random.int(1, 6) }, part).join("");
}

function numbers(random: Random, count: number, num: Table, format: Table, approximate: Table): void {
  for (const [next, wrap] of [[double, f64], [single, f32]] as const) {
    const values = Array.from({ length: count }, () => next(random));
    exactRows(num, values, wrap);
    for (const value of values) {
      format.add("text.format", wrap(value), str(wrap === f64 ? String(value) : singleText(value)));
      const digits = random.int(0, 100);
      format.add("text.toFixed", wrap(value), int(digits), str(value.toFixed(digits)));
      const few = random.int(0, 8);
      format.add("text.toFixed", wrap(value), int(few), str(value.toFixed(few)));
      const a = next(random), b = next(random);
      num.add("num.min", wrap(value), wrap(a), wrap(Math.min(value, a)));
      num.add("num.max", wrap(value), wrap(a), wrap(Math.max(value, a)));
      num.add("num.clamp", wrap(value), wrap(a), wrap(b), wrap(std.clamp<number>(value, a, b)));
    }
    // JavaScriptCore computes a power with an integer exponent of up to 1000 by repeated
    // multiplication, whose error grows to tens of units in the last place.
    const pairs = values.filter((value) => !Number.isInteger(value) || Math.abs(value) > 1000).slice(0, 120);
    approximateRows(approximate, values, pairs, wrap);
  }
  integerOperandRows(num, () => random.word(), Math.ceil(count / 20));
  for (let i = 0; i < count; i++) {
    const value = numberText(random), radix = random.int(2, 36);
    num.add("num.parseFloat", str(value), f64(parseFloat(value)));
    num.add("num.parseInt", str(value), int(radix), f64(parseInteger(value, radix)));
    const shortest = String(double(random));
    num.add("num.parseFloat", str(shortest), f64(parseFloat(shortest)));
    num.add("num.fromString", str(value), f64(numberFromText(value)));
    num.add("num.fromString", str(shortest), f64(Number(shortest)));
    const base = random.pick([2, 8, 16, 36]), digits = (random.word() * random.word() >> BigInt(random.int(0, 127))).toString(base);
    const literal = `${random.pick(["", " ", "+"])}${random.pick(["0x", "0X", "0o", "0b"])}${digits}`;
    num.add("num.fromString", str(literal), f64(numberFromText(literal)));
    const whole = BigInt.asIntN(64, random.word()) >> BigInt(random.int(0, 63));
    format.add("text.fromIntRadix", int(whole), int(radix), str(whole.toString(radix)));
  }
}

function texts(random: Random, count: number): Table {
  const table = new Table();
  for (let i = 0; i < count; i++) {
    const value = text(random, 9), part = pattern(random, value);
    indexRow(table, value, index(random), index(random));
    patternRows(table, value, part, index(random));
    replaceRows(table, value, part, random.list(4, () => random.pick(["$", "$", "&", "`", "'", "1", "<a>", "\u{1f600}", "x"])).join(""));
    caseRows(table, value);
    spaceRows(table, value);
    const length = random.int(-3, 30), filler = text(random, 3), other = text(random, 3), times = random.int(0, 4);
    table.add("text.padStart", str(value), int(length), str(filler), str(value.padStart(length, filler)));
    table.add("text.padEnd", str(value), int(length), str(filler), str(value.padEnd(length, filler)));
    table.add("text.repeat", str(value), int(times), str(value.repeat(times)));
    for (const [a, b] of [[value, other], [value, value + other], [other + value, other + part]] as const) {
      table.add("text.compare", str(a), str(b), int(a < b ? -1 : a > b ? 1 : 0));
      table.add("text.eq", str(a), str(b), bool(a === b));
    }
    const code = random.int(-2147483648, 2147483647) >> random.int(0, 31);
    table.add("text.fromCodePoint", int(code), str(std.fromCodePoint(code)));
    table.add("text.fromCharCode", int(code), str(String.fromCharCode(code)));
  }
  return table;
}

/**
 * Every assigned character alone and in the contexts that decide the form of a sigma.
 * Surrogates are not characters, and the ICU of macOS gives private use characters the
 * case properties of Apple's own symbols.
 */
function everyCharacter(table: Table): void {
  for (let code = 0; code < 0x1_f000; code++) {
    if (code >= 0xd800 && code <= 0xf8ff) continue;
    const character = String.fromCodePoint(code);
    caseRows(table, character);
    for (const context of [`a\u03a3${character}`, `a\u03a3${character}a`, `${character}\u03a3`]) table.add("text.toLowerCase", str(context), str(context.toLowerCase()));
    if (code < 0x1_0000) spaceRows(table, `${character}a${character}`);
  }
}

function arrays(random: Random, count: number): Table {
  const table = new Table();
  const small = (): number => random.int(0, 4);
  const maybe = (): number | undefined => random.int(0, 3) === 0 ? undefined : small();
  const stride = (): number => random.int(0, 19) === 0 ? index(random) : random.int(-6, 6);
  const float = (): number => random.pick([NaN, 0, -0, 1.5, Infinity]);
  for (let i = 0; i < count; i++) {
    const items = random.list(7, small);
    searchRows(table, items, small(), int);
    searchRows(table, random.list(7, float), float(), f64);
    searchRows(table, random.list(5, () => text(random, 1)), text(random, 1), str);
    searchRows(table, random.list(7, maybe), maybe(), (item) => optional(item, int));
    const a = index(random), b = index(random), other = random.list(7, small), separator = text(random, 2);
    const ints = (values: readonly number[]): Value => list(values.map(int));
    table.add("seq.slice", ints(items), int(a), int(b), ints(items.slice(a, b)));
    table.add("seq.concat", ints(items), ints(other), ints(items.concat(other)));
    table.add("seq.join", ints(items), str(separator), str(items.join(separator)));
    const words = random.list(5, () => random.int(0, 3) === 0 ? undefined : text(random, 2));
    table.add("seq.join", list(words.map((word) => word === undefined ? absent : str(word))), str(separator), str(words.join(separator)));
    lengthRows(table, items, [a], [b]);
    spliceRow(table, items, a, b, random.list(4, small));
    const nested = random.list(4, () => random.list(4, small));
    table.add("seq.flat", list(nested.map(ints)), ints(nested.flat()));
    rangeRows(table, items, other, a, b, random.int(-3, 9), random.pick([undefined, small()]));
    copyRectRows(table, random.list(20, small), random.list(20, small), {
      start: index(random), stride: stride(), sourceStart: index(random), sourceStride: stride(), width: random.int(0, 19) === 0 ? 2147483647 : random.int(-1, 6), height: random.int(-1, 5), skip: random.pick([undefined, small()]),
    });
    for (const [x, y] of [[items, other], [items, [...items]]] as const) table.add("val.equals", ints(x), ints(y), bool(std.equals(x, y)));
  }
  return table;
}

export function fuzz(seed: bigint, count: number): ReadonlyMap<string, string> {
  const random = new Random(seed);
  const num = new Table(), format = new Table(), approximate = new Table(), observed = new Table();
  numbers(random, count, num, format, approximate);
  const strings = texts(random, count);
  for (let i = 0; i < count; i++) {
    const value = text(random, 6), number = double(random), narrow = single(random);
    observed.add("canon", str(value), str(canon(value)));
    observed.add("canon", f64(number), str(canon(number)));
    observed.add("canon", f32(narrow), str(canon(narrow)));
  }
  return new Map([
    ["num.tsv", num.text()], ["format.tsv", format.text()], [APPROXIMATE, approximate.text()],
    ["text.tsv", strings.text()], ["seq.tsv", arrays(random, count).text()], ["canon.tsv", observed.text()],
  ]);
}

/** Rows for every character of the first two planes; the same for every seed. */
export function characters(): string {
  const table = new Table();
  everyCharacter(table);
  return table.text();
}

if (import.meta.main) {
  const [seed = "1", count = "20000", directory] = process.argv.slice(2);
  if (directory === undefined) throw new Error("usage: fuzz.ts <seed> <count> <directory>");
  mkdirSync(directory, { recursive: true });
  for (const [name, rows] of fuzz(BigInt(seed), Number(count)))
    writeFileSync(join(resolve(directory), name), name === "text.tsv" ? rows + characters() : rows);
}
