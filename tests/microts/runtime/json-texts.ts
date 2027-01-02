// Texts for JSON.parse: valid ones, and valid ones damaged by one edit.

import type { Choices } from "./coll-keys.ts";
import { numberText } from "./json-numbers.ts";

export type Hard = readonly [string, ...string[]];

const SPACE: readonly [string, ...string[]] = ["", "", "", "", " ", "\n", "\t", "\r", " \n\t\r "];

/** Characters as they are written between the quotes of a string. */
const CHARACTERS: readonly [string, ...string[]] = [
  "a", "b", "0", " ", "/", "'", "\u007f", "\u00e9", "\u2028", "\ufeff", "\uffff", "\ufffd", "\u65e5", "\u{1f600}", "\u{10ffff}",
  "\\n", "\\t", "\\b", "\\f", "\\r", "\\\"", "\\\\", "\\/", "\\u0041", "\\u0000", "\\u001F", "\\u00e9", "\\u00E9", "\\u2028", "\\uFFFF", "\\ufffd",
  "\\ud83d\\ude00", "\\uD83D\\uDE00", "\\udbff\\udfff", "\\ud800\\udc00",
];
/** Halves of surrogate pairs, alone or in an order that makes no pair. */
const HALVES: readonly [string, ...string[]] = [
  "\\ud83d", "\\ude00", "\\udbff", "\\udfff", "\\ud800\\ud800", "\\udc00\\ud800", "\\ud83d\\u0041", "\\ud83d\\n", "\\ud83da", "\\ud800\\ud83d\\ude00", "\\ud83d\\ude0",
];

const NAMES: readonly [string, ...string[]] = [
  "a", "b", "id", "name", "\\u0061", "\\u0069d", "n\\u0061me", "", "0", "1", "10", "01", "-1", "4294967294", "4294967295", "1.5", "__proto__",
  "constructor", "length", "toString", "\u00e9", "\\u00e9", "\\ud83d\\ude00", "\u{1f600}", "a b", "\\n",
];

function characters(random: Choices, halves: boolean): string {
  let out = "";
  for (let count = random.below(random.chance(10) ? 40 : 6); count > 0; count--) {
    out += halves && random.chance(10) ? random.pick(HALVES) : random.pick(CHARACTERS);
  }
  return out;
}

function text(random: Choices, hard: Hard, depth: number): string {
  const space = (): string => random.pick(SPACE);
  const list = (item: () => string): string => Array.from({ length: random.below(5) }, () => `${space()}${item()}${space()}`).join(",") || space();
  const form = random.below(depth > 0 ? 12 : 7);
  if (form < 2) return random.pick(["null", "true", "false"]);
  if (form < 4) return random.chance(30) ? numberText(random, hard) : String(random.below(200000) / random.pick([1, 1, 2, 10, 1000]) - 100);
  if (form < 7) return `"${characters(random, true)}"`;
  if (form < 9) return `[${list(() => text(random, hard, depth - 1))}]`;
  return `{${list(() => `"${random.chance(75) ? random.pick(NAMES) : characters(random, random.chance(30))}"${space()}:${space()}${text(random, hard, depth - 1)}`)}}`;
}

const INSERTED: readonly [string, ...string[]] = [
  ",", ",", ":", "[", "]", "{", "}", "\"", "\"", "\\", "/", "0", "1", "00", "-", "+", ".", "e", "E1", "u", "t", "n", "null", "true", "NaN", "Infinity", "undefined",
  "'", "_", "/**/", "//", "\u0000", "\u0001", "\u001f", "\n", "\t", "\u007f", "\u000b", "\u000c", "\u00a0", "\u0085", "\u2028", "\ufeff", "\u{1f600}", "0x1", "\\u12", "\\x41", "\\U0041",
];

function damaged(random: Choices, whole: string): string {
  // A text holds whole characters, so an edit does too.
  const all = [...whole], at = random.below(all.length + 1), length = 1 + random.below(3);
  switch (random.below(6)) {
    case 0: return all.slice(0, at).join("");
    case 1: all.splice(at, length); break;
    case 2: all.splice(at, 1, random.pick(INSERTED)); break;
    case 3: all.splice(at, 0, ...all.slice(at, at + length)); break;
    case 4: {
      const a = all[at], b = all[at + 1];
      if (a !== undefined && b !== undefined) all.splice(at, 2, b, a);
      break;
    }
    default: all.splice(at, 0, random.pick(INSERTED));
  }
  return all.join("");
}

export function parseText(random: Choices, hard: Hard): string {
  const space = (): string => random.pick(SPACE);
  const whole = `${space()}${text(random, hard, random.below(6))}${space()}`;
  return random.chance(45) ? damaged(random, whole) : whole;
}

/** The largest number of arrays and objects open at once in a text that is JSON, those of replaced members included. */
export function depthOf(json: string): number {
  let depth = 0, most = 0, quoted = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === "\"") quoted = false;
    } else if (c === "\"") quoted = true;
    else if (c === "[" || c === "{") most = Math.max(most, ++depth);
    else if (c === "]" || c === "}") depth--;
  }
  return most;
}
