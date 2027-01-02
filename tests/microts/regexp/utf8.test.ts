// Positions and sets over UTF-8 against the same text in code units.

import { expect, test } from "bun:test";
import { byteTest, charAfter, charBefore, pointStart } from "../../../microts/compiler/regexp/utf8.ts";
import { type CharSet, complement, DIGITS, EMPTY_SET, HALVES, has, HIGH_HALVES, LINE_ENDS, LOW_HALVES, MAX_POINT, MAX_UNIT, SPACES, WORD_CHARS } from "../../../microts/compiler/regexp/sets.ts";
import { random } from "../support/random.ts";
import { tables } from "./differential.ts";

const utf8 = new TextEncoder();

/** The characters of a text and the byte offset of each position, by the definition. */
function positionsOf(text: string, points: boolean): { readonly chars: readonly number[]; readonly offsets: readonly number[] } {
  const chars: number[] = [];
  const offsets = [0];
  let at = 0;
  for (const char of text) {
    const width = utf8.encode(char).length;
    if (points || char.length === 1) {
      chars.push(char.codePointAt(0) ?? 0);
    } else {
      chars.push(char.charCodeAt(0), char.charCodeAt(1));
      offsets.push(at + 2);
    }
    at += width;
    offsets.push(at);
  }
  return { chars, offsets };
}

test.each([false, true])("steps over UTF-8 in both directions, code points %p", (points) => {
  const draw = random(11);
  const edges = [0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xfffd, 0xffff, 0x10000, 0x103ff, 0x10400, 0x1f600, 0x3ffff, 0x40000, 0xfffff, 0x100000, 0x10ffff];
  for (let round = 0; round < 3000; round++) {
    const text = Array.from({ length: draw(8) }, () => String.fromCodePoint(draw(3) === 0 ? draw(0xd800) : (edges[draw(edges.length)] ?? 0))).join("");
    const bytes = utf8.encode(text);
    const { chars, offsets } = positionsOf(text, points);
    chars.forEach((char, i) => {
      const [from = 0, to = 0] = offsets.slice(i, i + 2);
      const after = charAfter(bytes, from, points);
      const before = charBefore(bytes, to, points);
      if (after?.char !== char || after.to !== to || before?.char !== char || before.to !== from) throw new Error(`${[...text].map((c) => c.codePointAt(0)?.toString(16)).join(" ")} at ${from}`);
    });
    expect(charAfter(bytes, bytes.length, points)).toBeUndefined();
    expect(charBefore(bytes, 0, points)).toBeUndefined();
  }
});

test("a start between two halves moves back with u", () => {
  const bytes = utf8.encode("a😀é");
  expect([0, 1, 3, 5].map((at) => pointStart(bytes, at))).toEqual([0, 1, 1, 5]);
});

const SETS: readonly (readonly [name: string, set: (top: number) => CharSet])[] = [
  ["\\d", () => DIGITS], ["\\w", () => WORD_CHARS], ["\\s", () => SPACES], ["\\S", (top) => complement(SPACES, top)], [".", (top) => complement(LINE_ENDS, top)],
  ["nothing", () => EMPTY_SET], ["everything", (top) => complement(EMPTY_SET, top)], ["high halves", () => HIGH_HALVES], ["low halves", () => LOW_HALVES],
  ["no halves", (top) => complement(HALVES, top)], ["letters", () => tables.property("L") ?? EMPTY_SET],
];

test.each([false, true])("the byte at a position decides the membership of every character, code points %p", (points) => {
  // All characters in one text; each half of a pair stands in it with every partner it has.
  let text = "";
  for (let point = 0; point <= MAX_POINT; point++) if (!has(HALVES, point)) text += String.fromCodePoint(point);
  const bytes = utf8.encode(text);
  const chars = new Int32Array(text.length);
  const leads = new Uint8Array(text.length);
  let count = 0;
  for (let next = charAfter(bytes, 0, points), at = 0; next !== undefined; at = next.to, next = charAfter(bytes, at, points)) {
    chars[count] = next.char;
    leads[count++] = bytes[at] ?? 0;
  }
  for (const [name, make] of SETS) {
    const set = make(points ? MAX_POINT : MAX_UNIT);
    const { always, decode } = byteTest(set, points);
    const inside = new Uint32Array(256);
    const outside = new Uint32Array(256);
    for (let i = 0; i < count; i++) {
      const counts = has(set, chars[i] ?? 0) ? inside : outside;
      const byte = leads[i] ?? 0;
      counts[byte] = (counts[byte] ?? 0) + 1;
    }
    for (let byte = 0; byte < 256; byte++) {
      const [some, others] = [inside[byte] !== 0, outside[byte] !== 0];
      if (has(always, byte) !== (some && !others) || has(decode, byte) !== (some && others)) throw new Error(`${name}: byte ${byte.toString(16)}`);
    }
  }
});

test("sets that need no decoding", () => {
  expect(byteTest(DIGITS, false)).toEqual({ always: [0x30, 0x39], decode: [] });
  // `[^"]` takes each character above ASCII whole.
  expect(byteTest(complement([0x22, 0x22], MAX_UNIT), false)).toEqual({ always: [0, 0x21, 0x23, 0xbf, 0xc2, 0xf4], decode: [] });
  expect(byteTest([0xe9, 0xe9], false)).toEqual({ always: [], decode: [0xc3, 0xc3] });
});
