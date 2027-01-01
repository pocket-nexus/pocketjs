// Rows of the groups num and math.

import * as std from "../../../framework/src/std-microts.ts";
import { DOUBLES, FLOATS, PAIR_DOUBLES, RANDOM_DOUBLES, RANDOM_FLOATS, SPACES } from "./inputs.ts";
import { bool, f32, f64, int, str, Table } from "./row.ts";
import type { Value } from "./row.ts";

interface IntType {
  readonly name: string;
  readonly bits: number;
  readonly signed: boolean;
}

const INT_TYPES: readonly IntType[] = [
  ...[8, 16, 32, 64].flatMap((bits) => [{ name: `i${bits}`, bits, signed: true }, { name: `u${bits}`, bits, signed: false }]),
  // The guest holds a usize as a u32.
  { name: "usize", bits: 32, signed: false },
];

const wrap = (type: IntType, value: bigint): bigint => type.signed ? BigInt.asIntN(type.bits, value) : BigInt.asUintN(type.bits, value);

type IntRow = (op: string, args: readonly bigint[], result: bigint) => void;

const intRow = (table: Table, type: IntType): IntRow => (op, args, result) => table.add(`${op}:${type.name}`, ...args.map(int), int(wrap(type, result)));

function pairRows(row: IntRow, a: bigint, b: bigint): void {
  row("num.idiv", [a, b], b === 0n ? 0n : a / b);
  row("num.imod", [a, b], b === 0n ? 0n : a % b);
  row("num.min", [a, b], a < b ? a : b);
  row("num.max", [a, b], a > b ? a : b);
}

/** `count` pairs of operands for each integer type, cut from random words to random widths. */
export function integerOperandRows(table: Table, word: () => bigint, count: number): void {
  for (const type of INT_TYPES) {
    const row = intRow(table, type);
    const operand = (): bigint => wrap(type, BigInt.asIntN(Number(word() % BigInt(type.bits)) + 1, word()));
    for (let i = 0; i < count; i++) {
      const a = operand(), b = operand();
      row("num.abs", [a], a < 0n ? -a : a);
      row("num.sign", [a], a > 0n ? 1n : a < 0n ? -1n : 0n);
      pairRows(row, a, b);
    }
  }
}

function integerRows(table: Table): void {
  for (const type of INT_TYPES) {
    const top = 1n << BigInt(type.signed ? type.bits - 1 : type.bits);
    const values = type.signed ? [-top, -top + 1n, -7n, -2n, -1n, 0n, 1n, 2n, 7n, 100n, top - 1n] : [0n, 1n, 2n, 7n, 100n, top / 2n, top - 1n];
    const row = intRow(table, type);
    for (const a of values) {
      row("num.abs", [a], a < 0n ? -a : a);
      row("num.sign", [a], a > 0n ? 1n : a < 0n ? -1n : 0n);
      for (const b of values) pairRows(row, a, b);
    }
    const bounds = values.filter((_, i) => i % 4 === 0);
    for (const a of values) for (const lower of bounds) for (const upper of bounds) {
      const raised = a > lower ? a : lower;
      row("num.clamp", [a, lower, upper], raised < upper ? raised : upper);
    }
  }
}

/** The functions ECMAScript defines exactly. */
const EXACT: readonly (readonly [string, (x: number) => number])[] = [
  ["math.floor", Math.floor], ["math.ceil", Math.ceil], ["math.round", Math.round], ["math.trunc", Math.trunc], ["math.sqrt", Math.sqrt],
  ["num.abs", Math.abs], ["num.sign", Math.sign],
];

const TO_INT: readonly (readonly [string, (x: number) => number])[] = [
  ["num.truncToInt", std.trunc], ["num.floorToInt", std.floor], ["num.ceilToInt", std.ceil], ["num.roundToInt", std.round],
];

/** Distinct after rounding to single precision, where 5e-324 is 0. */
const PAIR_FLOATS: readonly number[] = [...new Map(PAIR_DOUBLES.map((x) => [Object.is(Math.fround(x), -0) ? "-0" : String(Math.fround(x)), Math.fround(x)])).values()];

/** The functions of one operand that are exact. */
export function exactRows(table: Table, values: readonly number[], float: (x: number) => Value): void {
  for (const x of values) {
    for (const [op, fn] of EXACT) table.add(op, float(x), float(fn(x)));
    for (const [op, fn] of TO_INT) table.add(op, float(x), int(fn(x)));
    table.add("num.isNaN", float(x), bool(Number.isNaN(x)));
    table.add("num.isFinite", float(x), bool(Number.isFinite(x)));
    table.add("num.isInteger", float(x), bool(Number.isInteger(x)));
  }
}

function floatRows(table: Table, values: readonly number[], float: (x: number) => Value): void {
  exactRows(table, values, float);
  const pairs = [-Infinity, -1.5, -0, 0, 1.5, 2, Infinity, NaN];
  for (const a of pairs) for (const b of pairs) {
    table.add("num.min", float(a), float(b), float(Math.min(a, b)));
    table.add("num.max", float(a), float(b), float(Math.max(a, b)));
  }
  const bounds = [-Infinity, -1, -0, 0, 1, NaN];
  for (const a of [-2, -0.5, -0, 0, 0.5, 2, NaN]) for (const lower of bounds) for (const upper of bounds)
    table.add("num.clamp", float(a), float(lower), float(upper), float(std.clamp<number>(a, lower, upper)));
}

const INTEGER_TEXTS: readonly string[] = [
  "", " ", "0", "-0", "+0", "42", "-42", "+42", "--1", "+-1", "  17px", "\t\n\u00a0\ufeff12", "\u008512", "3.99", "1e3", ".5", "px1",
  "0x", "0x1F", "0X1f", "-0x10", "0x1G", "x10", "00x1", "0b101", "101", "129", "zz", "Zz9", "deadBEEF", "\uff11", "1_000", "1\u{1f600}",
  "2147483648", "9007199254740991", "9007199254740993", "9007199254740995", "18446744073709551615", "18446744073709551616",
  "18446744073709553664", "18446744073709553665", "123456789012345678901234567890", "-340282366920938463463374607431768211457",
  // 2^1024 - 2^970 rounds to infinity; one less is the largest double.
  (2n ** 1024n - 2n ** 970n).toString(), (2n ** 1024n - 2n ** 970n - 1n).toString(), "9".repeat(400),
  // The lowest 1056 bits of this number are zero.
  (2n ** 1056n).toString(), `${"0".repeat(400)}5`,
];

/**
 * `parseInt`. Above 2^53 JavaScriptCore accumulates rounding errors, for a radix of 2 or 16
 * against ECMAScript, so the digits it accepts are converted through BigInt, which rounds once.
 */
export function parseInteger(text: string, radix: number): number {
  const engine = parseInt(text, radix);
  if (!(Math.abs(engine) > Number.MAX_SAFE_INTEGER)) return engine;
  const unsigned = text.trimStart().replace(/^[+-]/, "");
  let value = 0n;
  for (const digit of radix === 16 ? unsigned.replace(/^0x/i, "") : unsigned) {
    const weight = parseInt(digit, radix);
    if (Number.isNaN(weight)) break;
    value = value * BigInt(radix) + BigInt(weight);
  }
  return Math.sign(engine) * Number(value);
}

/** `Number(text)`, with the integer literals of the radixes 16, 8 and 2 converted through BigInt, which rounds once. */
export function numberFromText(text: string): number {
  const engine = Number(text);
  return /^0[xob]/i.test(text.trim()) && !Number.isNaN(engine) ? Number(BigInt(text.trim())) : engine;
}

const LITERALS: readonly string[] = [
  "0x1f", "0XfF", "0o17", "0O7", "0b101", "0B1", "0b", "0o", "0o8", "0b2", "0xg", "0x1.5", "0x-1", "0x+1", "+0x10", "-0b1", "+0o7", "0x 1", " 0x1f\n", "0x1_0",
  "0x20000000000001", "0x20000000000003", "0xffffffffffffffffffffffffffffffff", `0b1${"0".repeat(52)}11`, "0o777777777777777777777", `0x${"f".repeat(256)}`, `0x${"0".repeat(300)}1`,
  "1 2", "1\t", "\n-1.5e3\r\n", "- 1", "1,5", "1n", "1f", "1e5e5", "1e+", "Infinity ", " -Infinity", "--Infinity", "INFINITY", "Infinity1", "+", "-", "++1", "1-", "00012", "-00.50",
];

function parseRows(table: Table): void {
  for (const text of INTEGER_TEXTS) {
    table.add("num.parseInt", str(text), int(0), f64(parseInt(text)));
    for (const radix of [2, 3, 8, 10, 16, 32, 36, 1, 37, -1]) table.add("num.parseInt", str(text), int(radix), f64(parseInteger(text, radix)));
  }
  const binary = `1${"0".repeat(52)}1`;
  for (const tail of ["", "0", "1", "0".repeat(20), `${"0".repeat(80)}1`])
    table.add("num.parseInt", str(binary + tail), int(2), f64(parseInteger(binary + tail, 2)));
  const texts = [
    ...INTEGER_TEXTS, "1.", "1..2", "1.5.2", "-.5", ".", "-", "+", "+.", "e5", ".e5", "1e", "1e+", "1e-", "1e5", "1E5", "1e+5x", "1e-5", "1.25e-3",
    "1.5e", "5e-324", "2e-324", "3e-324", "2.2250738585072011e-308", "1.7976931348623157e308", "1.7976931348623159e308", "1e400", "-1e400", "1e-400", "-1e-400",
    "Infinity", "-Infinity", "+Infinity", " Infinityx", "infinity", "Inf", "NaN", "nan", "0.1", "0.30000000000000004", "8.5e1000000000000000000000",
    "9007199254740992.5", "9007199254740993.00000000000000000000001", "0.000000000000000000000000000000000000001e39", "\u20281.5",
  ];
  for (const text of texts) table.add("num.parseFloat", str(text), f64(parseFloat(text)));
  for (const value of [...DOUBLES, ...RANDOM_DOUBLES]) table.add("num.parseFloat", str(String(value)), f64(value === 0 ? 0 : value));
  const spaced = SPACES.flatMap((space) => [space, `${space}1`, `1${space}`, `${space}-1.5${space}${space}`, `1${space}2`]);
  for (const text of [...texts, ...LITERALS, ...spaced]) table.add("num.fromString", str(text), f64(numberFromText(text)));
  for (const value of [...DOUBLES, ...RANDOM_DOUBLES]) table.add("num.fromString", str(String(value)), f64(Number(String(value))));
}

export function numTable(): Table {
  const table = new Table();
  integerRows(table);
  floatRows(table, [...DOUBLES, ...RANDOM_DOUBLES], f64);
  floatRows(table, [...FLOATS, ...RANDOM_FLOATS], f32);
  parseRows(table);
  return table;
}

const APPROXIMATE: readonly (readonly [string, (x: number) => number])[] = [
  ["math.cbrt", Math.cbrt], ["math.sin", Math.sin], ["math.cos", Math.cos], ["math.tan", Math.tan], ["math.asin", Math.asin],
  ["math.acos", Math.acos], ["math.atan", Math.atan], ["math.exp", Math.exp], ["math.log", Math.log], ["math.log2", Math.log2], ["math.log10", Math.log10],
];
const APPROXIMATE_PAIRS: readonly (readonly [string, (a: number, b: number) => number])[] = [
  ["math.atan2", Math.atan2], ["math.pow", Math.pow], ["math.hypot", Math.hypot],
];

/**
 * The functions whose last digits ECMAScript leaves to the engine. Results are compared
 * within a tolerance, here and in the Rust tests.
 */
export function approximateRows(table: Table, values: readonly number[], pairs: readonly number[], float: (x: number) => Value): void {
  for (const x of values) for (const [op, fn] of APPROXIMATE) table.add(op, float(x), float(fn(x)));
  for (const a of pairs) for (const b of pairs) for (const [op, fn] of APPROXIMATE_PAIRS) table.add(op, float(a), float(b), float(fn(a, b)));
}

export function approximateTable(): Table {
  const table = new Table();
  const unit = Array.from({ length: 33 }, (_, i) => (i - 16) / 16);
  approximateRows(table, [...DOUBLES, ...RANDOM_DOUBLES, ...unit], PAIR_DOUBLES, f64);
  approximateRows(table, [...FLOATS, ...RANDOM_FLOATS, ...unit], PAIR_FLOATS, f32);
  return table;
}
