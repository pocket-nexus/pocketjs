// Every set a pattern can name, compared with the guest on every character.

import { expect, test } from "bun:test";
import { NO_FLAGS, parseFlags, type PatternFlags } from "../../../microts/compiler/regexp/flags.ts";
import { constantText, parsePattern } from "../../../microts/compiler/regexp/parse.ts";
import { resolvePattern } from "../../../microts/compiler/regexp/resolve.ts";
import {
  type CharSet, complement, difference, equalSets, forEachRange, HALVES, has, intersect, isDisjoint, isSubset, MAX_POINT, MAX_UNIT, sizeOf, union,
} from "../../../microts/compiler/regexp/sets.ts";
import { UnicodeTables } from "../../../microts/compiler/regexp/unicode.ts";
import { random } from "../support/random.ts";
import { guestMembers } from "./guest.ts";

const tables = new UnicodeTables();

function flagsOf(text: string): PatternFlags {
  const result = parseFlags(text);
  return result.kind === "flags" ? result.flags : NO_FLAGS;
}

function setOf(text: string, flags: string): CharSet {
  const result = parsePattern(constantText(text), flagsOf(flags), tables);
  if (result.kind !== "pattern") throw new Error(`/${text}/${flags}: ${result.issues[0]?.message}`);
  const { root } = resolvePattern(result.syntax, tables);
  if (root.kind !== "set") throw new Error(`/${text}/${flags} is not one set`);
  return root.set;
}

function compare(text: string, flags: string): void {
  const top = flags.includes("u") || flags.includes("v") ? MAX_POINT : MAX_UNIT;
  const guest = guestMembers(new RegExp(`^(?:${text})$`, flags), top);
  const ours = setOf(text, flags);
  if (!equalSets(guest, ours)) {
    const wrong = [...difference(guest, ours), ...difference(ours, guest)].slice(0, 6).map((char) => char.toString(16));
    throw new Error(`/${text}/${flags} differs from the guest at ${wrong.join(" ")}`);
  }
}

const PLAIN = ["\\d", "\\D", "\\s", "\\S", "\\w", "\\W", ".", "[^]", "[]", "[a-z]", "[^a-z]", "k", "\\u017f", "\\u00e5", "[\\W]", "[^\\W]", "[\\s\\S]", "[^\\x00-\\x7f]", "[\\ud800-\\udbff]", "\\u03c3", "[^\\u03c2]", "\\u0130", "i", "\\u1e9e", "\\u00df"];
const PROPERTIES = [
  "Any", "ASCII", "L", "Lu", "Ll", "Lt", "N", "Nd", "P", "S", "Z", "C", "Cs", "Cn", "Alphabetic", "White_Space", "ID_Start", "Emoji", "Emoji_Presentation",
  "Script=Greek", "Script=Han", "sc=Latn", "scx=Cyrl", "Script_Extensions=Deva", "General_Category=Uppercase_Letter", "gc=Mn", "Uppercase", "Lowercase",
  "Changes_When_Lowercased",
];

test.each(["", "s", "i", "is"])("sets without u and v, flags %p", (flags) => {
  for (const text of PLAIN) compare(text, flags);
});

test.each(["u", "su", "iu", "v", "iv"])("sets of code points, flags %p", (flags) => {
  for (const text of [...PLAIN, "\\u{1f600}", "[\\u{10400}-\\u{10410}]", "[^\\u{10428}]"]) compare(text, flags);
});

test.each(["u", "iu", "v", "iv"])("properties and their complements, flags %p", (flags) => {
  for (const name of PROPERTIES) {
    compare(`\\p{${name}}`, flags);
    compare(`\\P{${name}}`, flags);
  }
});

test("properties inside classes", () => {
  for (const flags of ["u", "iu", "v", "iv"]) for (const text of ["[\\p{Lu}]", "[^\\p{Lu}]", "[\\P{Lu}]", "[^\\P{Lu}]", "[\\p{Lu}\\d]"]) compare(text, flags);
});

test("operations of the flag v", () => {
  for (const flags of ["v", "iv"]) {
    for (const text of ["[\\p{L}--\\p{Lu}]", "[\\w&&[^a-f]]", "[[a-z]--[aeiou]]", "[^[a-z]--[aeiou]]", "[\\p{L}&&\\p{ASCII}]", "[\\p{L}--[a-z]--[A-Z]]", "[\\q{a|k|\\u{17f}}]", "[^\\q{s}]", "[[^a]--[A-Z]]", "[\\W--\\P{L}]", "[[\\p{Lu}][0-9]_]"]) compare(text, flags);
  }
});

// For each bit of a code point, the set of the characters that have it: a character that is
// equal to one with another value of the bit is in both halves, so the 42 sets together
// determine every case class, and a class the tables lack would show in one of them.
test.each([["i", MAX_UNIT, "unit"], ["iu", 0x1ffff, "point"]] as const)("case classes are complete, flags %p", (flags, top, mode) => {
  const everyChar: string[] = [];
  for (let char = 0; char <= top; char++) everyChar.push(String.fromCodePoint(char));
  for (let bit = 0; 1 << bit <= top; bit++) {
    for (const value of [0, 1]) {
      const bits: number[] = [];
      for (let first = value << bit; first <= top; first += 2 << bit) bits.push(first, Math.min(first + (1 << bit) - 1, top));
      // Halves have no case, and the escapes of two halves in a row would be read as a pair.
      const members = difference(bits, HALVES);
      // Raw characters where possible: the guest limits the length of a pattern.
      const written = (char: number): string => (char < 0x80 ? `\\u${char.toString(16).padStart(4, "0")}` : String.fromCodePoint(char));
      let text = "";
      forEachRange(members, (first, last) => (text += first === last ? written(first) : `${written(first)}-${written(last)}`));
      const guest = new RegExp(`^[${text}]$`, flags);
      const closed = tables.closeOverCase(members, mode);
      for (let char = 0; char <= top; char++) {
        if (guest.test(everyChar[char] ?? "") !== has(closed, char)) throw new Error(`flags ${flags}, bit ${bit} = ${value}: U+${char.toString(16)}`);
      }
    }
  }
});

test("the algebra of sets agrees with its definition", () => {
  const next = random(7);
  const draw = (): CharSet => union(...Array.from({ length: next(5) }, (): CharSet => { const first = next(60); return [first, first + next(6)]; }));
  for (let round = 0; round < 4000; round++) {
    const [a, b] = [draw(), draw()];
    const both = { union: union(a, b), intersect: intersect(a, b), difference: difference(a, b), complement: complement(a, 50) };
    let members = 0;
    for (let char = 0; char <= 70; char++) {
      const [inA, inB] = [has(a, char), has(b, char)];
      expect([has(both.union, char), has(both.intersect, char), has(both.difference, char), has(both.complement, char)]).toEqual([inA || inB, inA && inB, inA && !inB, !inA && char <= 50]);
      if (inA) members++;
    }
    expect(sizeOf(a)).toBe(members);
    expect(isDisjoint(a, b)).toBe(both.intersect.length === 0);
    expect(isSubset(a, b)).toBe(both.difference.length === 0);
  }
});
