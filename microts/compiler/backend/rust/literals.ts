import { assert, unreachable } from "../../support/assert.ts";
import type { Lit } from "./ast.ts";

/** The Rust token for a literal. */
export function literalText(lit: Lit): string {
  switch (lit.kind) {
    case "int":
      assert(lit.value >= 0n, "a negative integer is a unary minus around a literal");
      return `${lit.value}${lit.suffix ?? ""}`;
    case "float":
      return floatText(lit.suffix === "f32" ? f32Value(lit.value) : lit.value) + (lit.suffix ?? "");
    case "bool":
      return lit.value ? "true" : "false";
    case "char": {
      const code = lit.value.codePointAt(0);
      assert(
        code !== undefined && lit.value === String.fromCodePoint(code),
        "a char literal holds one code point",
      );
      return `'${escapeText(lit.value, "'")}'`;
    }
    case "str":
      return `"${escapeText(lit.value, '"')}"`;
    case "byteStr":
      return `b"${escapeBytes(lit.bytes)}"`;
    default:
      return unreachable(lit, "literal");
  }
}

/**
 * A number whose decimal rustc rounds to `Math.fround(value)`. Rounding the decimal instead
 * of the f64 makes a difference only when the f64 is halfway between two f32 values: its
 * shortest decimal may lie on either side. The f32 itself is printed then.
 */
function f32Value(value: number): number {
  const rounded = Math.fround(value);
  assert(Number.isFinite(rounded), "an f32 literal is in the range of f32");
  const mirrored = 2 * value - rounded;
  return Math.fround(mirrored) === mirrored ? rounded : value;
}

/**
 * JavaScript's shortest round-trip decimal, which Rust parses to the same f64. Exponent
 * forms are float literals in Rust as they are; an integral value needs a fraction.
 */
function floatText(value: number): string {
  assert(Number.isFinite(value), "a float literal is finite");
  assert(value > 0 || Object.is(value, 0), "a negative float is a unary minus around a literal");
  const text = String(value);
  return text.includes(".") || text.includes("e") ? text : `${text}.0`;
}

function escapeText(text: string, quote: string): string {
  let out = "";
  for (const char of text) out += char === quote ? `\\${char}` : escapeChar(char);
  return out;
}

function escapeChar(char: string): string {
  switch (char) {
    case "\n":
      return "\\n";
    case "\r":
      return "\\r";
    case "\t":
      return "\\t";
    case "\0":
      return "\\0";
    case "\\":
      return "\\\\";
    // Every other character stands for itself where it can be seen.
    default: {
      const code = char.codePointAt(0) ?? 0;
      // Iterating a string yields an unpaired surrogate as a character of its own.
      assert(code < 0xd800 || code > 0xdfff, "a Rust string cannot hold a lone surrogate");
      return isInvisible(code) ? codeEscape(code) : char;
    }
  }
}

function codeEscape(code: number): string {
  return `\\u{${code.toString(16)}}`;
}

/** The text of a comment line, with characters rustc rejects in comments written as escapes. */
export function commentText(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const surrogate = code >= 0xd800 && code <= 0xdfff;
    out += code !== 0x09 && (surrogate || isInvisible(code)) ? codeEscape(code) : char;
  }
  return out;
}

/**
 * Control and format characters. The bidirectional controls among them are an error in
 * Rust source (lint text_direction_codepoint_in_literal); the others are valid but would
 * make two different literals look equal.
 */
function isInvisible(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0xad ||
    code === 0x61c ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x206f) ||
    code === 0xfeff ||
    (code >= 0xfff9 && code <= 0xfffb) ||
    (code >= 0xe0000 && code <= 0xe0fff)
  );
}

function escapeBytes(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    if (byte === 0x22 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
    else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
    else out += `\\x${byte.toString(16).padStart(2, "0")}`;
  }
  return out;
}
