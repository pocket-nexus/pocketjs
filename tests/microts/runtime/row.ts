// The text of the differential fixtures of the runtime crate.
//
// One row per line: the operation, its arguments and the result JavaScript computes,
// separated by tabs:
//
//   text.slice<TAB>sabc<TAB>i-2<TAB>i2147483647<TAB>sbc
//
// A value is a tag and its text:
//
//   i<decimal>   an integer of any width        d<number>    an f64
//   f<number>    an f32, written as the double  s<text>      a string
//   btrue        a boolean                      u            an absent value
//   [a|b]        an array
//
// Strings escape every character outside a printable ASCII subset as \u{hex}. The reader is
// engine/microts-next/tests/support/mod.rs.

import { unreachable } from "../../../microts/compiler/support/assert.ts";

export type Value =
  | { readonly kind: "int"; readonly value: number | bigint }
  | { readonly kind: "f64" | "f32"; readonly value: number }
  | { readonly kind: "str"; readonly value: string }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "list"; readonly items: readonly Value[] };

export const int = (value: number | bigint): Value => {
  if (typeof value === "number" && !Number.isInteger(value)) throw new Error(`not an integer: ${value}`);
  return { kind: "int", value };
};
export const f64 = (value: number): Value => ({ kind: "f64", value });
/** Rounds to single precision. */
export const f32 = (value: number): Value => ({ kind: "f32", value: Math.fround(value) });
/** A Rust string holds JavaScript's string after `toWellFormed`. */
export const str = (value: string): Value => ({ kind: "str", value: value.toWellFormed() });
export const bool = (value: boolean): Value => ({ kind: "bool", value });
export const absent: Value = { kind: "absent" };
export const list = (items: readonly Value[]): Value => ({ kind: "list", items });
export const optional = <T>(value: T | undefined, wrap: (value: T) => Value): Value => value === undefined ? absent : wrap(value);

function number(value: number): string {
  return Object.is(value, -0) ? "-0" : String(value);
}

function encode(value: Value): string {
  switch (value.kind) {
    case "int": return `i${value.value}`;
    case "f64": return `d${number(value.value)}`;
    case "f32": return `f${number(value.value)}`;
    case "str": return `s${value.value.replace(/[^!-Z^-{}~]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)}`;
    case "bool": return `b${value.value}`;
    case "absent": return "u";
    case "list": return `[${value.items.map(encode).join("|")}]`;
    default: return unreachable(value);
  }
}

/** Rows in the order they were added. */
export class Table {
  readonly #rows: string[] = [];

  /** The last value is the result. */
  add(op: string, ...values: readonly Value[]): void {
    this.#rows.push([op, ...values.map(encode)].join("\t"));
  }

  text(): string {
    return `${this.#rows.join("\n")}\n`;
  }
}
