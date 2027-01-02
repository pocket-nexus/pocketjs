// The lines of the differential fixture of the texts of two widths.
//
// A line is an operation, its operands and the result of the guest, separated by tabs. The text
// operands come before the numbers:
//
//   slice<TAB>sabc<TAB>i-2<TAB>i3<TAB>sbc
//
// A value is a tag and its text:
//
//   s<units>     a text                         #<length>:<hash>   a long text
//   i<decimal>   an integer                     d<number>          a double
//   btrue        a boolean                      u                  an absent value
//   [a|b]        an array                       @<digit>           the text in a register
//
// A text has its units as they are for a printable subset of ASCII and as %hhhh for the others,
// so half of a surrogate pair has a form. The hash is FNV-1a over the two bytes of each unit, the
// low one first. The lines of a chain follow a line `start` with the first texts of the registers,
// and an operation `slice>2` stores its result in register 2. The reader is
// engine/microts-next/tests/txt_guest/row.rs.

import { unreachable } from "../../../microts/compiler/support/assert.ts";

export type Value =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "register"; readonly register: number }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "list"; readonly items: readonly Value[] };

export const text = (value: string): Value => ({ kind: "text", text: value });
export const register = (index: number): Value => ({ kind: "register", register: index });
export const number = (value: number): Value => ({ kind: "number", value });
export const bool = (value: boolean): Value => ({ kind: "bool", value });
export const absent: Value = { kind: "absent" };
export const list = (items: readonly Value[]): Value => ({ kind: "list", items });
export const optional = <T>(value: T | undefined, wrap: (value: T) => Value): Value => value === undefined ? absent : wrap(value);

/** A longer text is written as its length and hash. */
const LONG = 160;

function hash(value: string): number {
  let state = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    state = Math.imul(state ^ (unit & 0xff), 0x01000193);
    state = Math.imul(state ^ (unit >> 8), 0x01000193);
  }
  return state >>> 0;
}

const isPlain = (unit: number): boolean => unit > 0x20 && unit < 0x7f && unit !== 0x25 && unit !== 0x5b && unit !== 0x5d && unit !== 0x7c;

function units(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    out += isPlain(unit) ? String.fromCharCode(unit) : `%${unit.toString(16).padStart(4, "0")}`;
  }
  return out;
}

/** An integer that fits an `i32` is one in the Rust test, which has the same operation for both types. */
function encodeNumber(value: number): string {
  if (Object.is(value, -0)) return "d-0";
  return (value | 0) === value ? `i${value}` : `d${value}`;
}

export function encode(value: Value): string {
  switch (value.kind) {
    case "text": return value.text.length > LONG ? `#${value.text.length}:${hash(value.text)}` : `s${units(value.text)}`;
    case "register": return `@${value.register}`;
    case "number": return encodeNumber(value.value);
    case "bool": return `b${value.value}`;
    case "absent": return "u";
    case "list": return `[${value.items.map(encode).join("|")}]`;
    default: return unreachable(value);
  }
}

/** A text operand: a long one is written in full. */
export const encodeOperand = (value: Value): string => value.kind === "text" ? `s${units(value.text)}` : encode(value);
