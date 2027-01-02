// The form of characters and sets over UTF-8, the text of native code.
//
// A position in a text is a byte offset. Without u and v a character of a pattern is a UTF-16
// code unit, and a character above U+FFFF, which takes four bytes, is two of them: its high half
// stands at its first byte and its low half at its third. So the byte at a position names the
// kind of character there, and how far the next position is:
//
//   00..7f  ASCII                              1 byte
//   80..bf  low half; only without u and v     2 bytes
//   c2..df  U+0080..U+07FF                     2 bytes
//   e0..ef  U+0800..U+FFFF, no halves          3 bytes
//   f0..f4  above U+FFFF                       4 bytes as a code point, 2 to its low half
//
// The bytes of a text are well-formed UTF-8: a half without its partner is not in it.

import { type CharSet, isDisjoint, isSubset, union } from "./sets.ts";

/** What the byte at a position decides about the membership of the character there. */
export interface ByteTest {
  /** Bytes whose characters are all in the set. */
  readonly always: CharSet;
  /** Bytes with characters in the set and others; the character has to be decoded. */
  readonly decode: CharSet;
}

/** The characters that the byte at a position can begin. Empty for a byte that is at no position. */
export function charsAtByte(byte: number, points: boolean): CharSet {
  if (byte < 0x80) return [byte, byte];
  if (byte < 0xc0) {
    // The low four bits of the third byte are the upper four of the ten bits of a low half.
    const first = 0xdc00 + ((byte & 0x0f) << 6);
    return points ? [] : [first, first + 0x3f];
  }
  if (byte < 0xc2 || byte > 0xf4) return [];
  if (byte < 0xe0) return [(byte & 0x1f) << 6, ((byte & 0x1f) << 6) + 0x3f];
  if (byte < 0xf0) {
    const first = (byte & 0x0f) << 12;
    // e0 begins nothing below U+0800, and ed nothing from U+D800 on.
    return [Math.max(first, 0x800), byte === 0xed ? 0xd7ff : first + 0xfff];
  }
  const first = Math.max((byte & 7) << 18, 0x10000);
  const last = Math.min(((byte & 7) << 18) + 0x3ffff, 0x10ffff);
  return points ? [first, last] : [highHalf(first), highHalf(last)];
}

function highHalf(point: number): number {
  return 0xd800 + ((point - 0x10000) >> 10);
}

/** The test of a set by the byte at the position. */
export function byteTest(set: CharSet, points: boolean): ByteTest {
  const always: CharSet[] = [];
  const decode: CharSet[] = [];
  for (let byte = 0; byte <= 0xf4; byte++) {
    const chars = charsAtByte(byte, points);
    if (isDisjoint(chars, set)) continue;
    (isSubset(chars, set) ? always : decode).push([byte, byte]);
  }
  return { always: union(...always), decode: union(...decode) };
}

/** The bytes from the position to the next one. */
export function byteWidth(byte: number, points: boolean): number {
  if (byte < 0x80) return 1;
  if (byte < 0xe0) return 2;
  if (byte < 0xf0) return 3;
  return points ? 4 : 2;
}

/** A character and the position on its other side. */
export interface CharBeside {
  readonly char: number;
  readonly to: number;
}

/** The character from `at` on; undefined at the end of the text. */
export function charAfter(bytes: Uint8Array, at: number, points: boolean): CharBeside | undefined {
  const byte = bytes[at];
  if (byte === undefined) return undefined;
  const to = at + byteWidth(byte, points);
  const low = (offset: number): number => (bytes[at + offset] ?? 0) & 0x3f;
  if (byte < 0x80) return { char: byte, to };
  if (byte < 0xc0) return { char: 0xdc00 + ((byte & 0x0f) << 6) + low(1), to };
  if (byte < 0xe0) return { char: ((byte & 0x1f) << 6) | low(1), to };
  if (byte < 0xf0) return { char: ((byte & 0x0f) << 12) | (low(1) << 6) | low(2), to };
  const point = ((byte & 7) << 18) | (low(1) << 12) | (low(2) << 6) | low(3);
  return { char: points ? point : highHalf(point), to };
}

/** The character that ends at `at`; undefined at the start of the text. */
export function charBefore(bytes: Uint8Array, at: number, points: boolean): CharBeside | undefined {
  if (at === 0) return undefined;
  // From the low half of a pair, two bytes back is the first byte of the four.
  let to = at - 1;
  while (isContinuation(bytes[to])) to--;
  if (!points && at - to === 4) to += 2;
  const before = charAfter(bytes, to, points);
  return before === undefined ? undefined : { char: before.char, to };
}

/** With u and v a search that starts between two halves starts at the first of them. */
export function pointStart(bytes: Uint8Array, at: number): number {
  return isContinuation(bytes[at]) ? at - 2 : at;
}

function isContinuation(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x80 && byte < 0xc0;
}
