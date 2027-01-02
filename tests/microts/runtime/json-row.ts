// The lines of the differential fixture of the JSON module. Fields are separated by tabs:
//
//   parse      <limit> <text> <outcome>    JSON.parse(text) with at most <limit> open arrays and objects
//   number     <text> <bits>               JSON.parse(text) of a number, as the bits of the double
//   double     <bits> <text>               JSON.stringify(x), and the text read again
//   stringify  <indent> <value> <text>     JSON.stringify(value, null, indent)
//
// An outcome is `syntax`, `depth` or a value. A value is a list of parts separated by spaces:
//
//   z  null        u  undefined      d<bits>     a number, as 16 hexadecimal digits
//   t  true        s<text>           g<bits>     an f32, as 8 hexadecimal digits
//   f  false       [ ... ]           i<decimal>  a declared integer
//                  { s<name> value ... }
//
// A text writes each character outside `!` to `~`, and `%`, as %hex;. An indent is n<number> or
// t<text>. The reader is engine/microts-next/tests/json_guest/main.rs.

import { unreachable } from "../../../microts/compiler/support/assert.ts";

/** A value with the storage a native program gives each number. */
export type Node =
  | { readonly kind: "null" | "undefined" }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "f64" | "f32" | "int"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "array"; readonly items: readonly Node[] }
  | { readonly kind: "object"; readonly members: readonly (readonly [string, Node])[] };

/** A Rust string holds JavaScript's string after `toWellFormed`. */
export function encodeText(text: string): string {
  return text.toWellFormed().replace(/[^!-~]|%/gu, (c) => `%${(c.codePointAt(0) ?? 0).toString(16)};`);
}

const hex = (word: number): string => word.toString(16).padStart(8, "0");

export function bitsOf(value: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return hex(view.getUint32(0)) + hex(view.getUint32(4));
}

function bitsOfSingle(value: number): string {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value);
  return hex(view.getUint32(0));
}

export function encodeValue(node: Node): string {
  switch (node.kind) {
    case "null": return "z";
    case "undefined": return "u";
    case "boolean": return node.value ? "t" : "f";
    case "f64": return `d${bitsOf(node.value)}`;
    case "f32": return `g${bitsOfSingle(node.value)}`;
    case "int": return `i${node.value}`;
    case "text": return `s${encodeText(node.value)}`;
    case "array": return ["[", ...node.items.map(encodeValue), "]"].join(" ");
    case "object": return ["{", ...node.members.flatMap(([name, value]) => [`s${encodeText(name)}`, encodeValue(value)]), "}"].join(" ");
    default: return unreachable(node);
  }
}

/** The value of `JSON.parse`, in the enumeration order of its objects. */
export function nodeOf(value: unknown): Node {
  if (value === null) return { kind: "null" };
  if (typeof value === "boolean") return { kind: "boolean", value };
  if (typeof value === "number") return { kind: "f64", value };
  if (typeof value === "string") return { kind: "text", value };
  if (Array.isArray(value)) return { kind: "array", items: value.map(nodeOf) };
  if (typeof value === "object") return { kind: "object", members: Object.entries(value).map(([name, item]) => [name, nodeOf(item)]) };
  throw new Error(`JSON.parse gave a ${typeof value}`);
}

/** The value as an object of the guest. */
export function guestValue(node: Node): unknown {
  switch (node.kind) {
    case "null": return null;
    case "undefined": return undefined;
    case "boolean": case "f64": case "f32": case "int": case "text": return node.value;
    case "array": return node.items.map(guestValue);
    // `fromEntries` defines each property, also one with the name `__proto__`.
    case "object": return Object.fromEntries(node.members.map(([name, value]) => [name, guestValue(value)]));
    default: return unreachable(node);
  }
}
