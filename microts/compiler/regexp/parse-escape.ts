// Escapes: `\` and what follows it, outside and inside a class.

import { type Cursor, hexDigit, isDigit, isLetter, isOctalDigit, isOneOf, joinHalves } from "./cursor.ts";
import { MAX_POINT } from "./sets.ts";
import type { ClassLetter, ClassSet } from "./syntax.ts";
import type { UnicodeTables } from "./unicode.ts";

export interface EscapeContext {
  readonly cursor: Cursor;
  readonly tables: UnicodeTables;
  /** The flag v. */
  readonly unicodeSets: boolean;
  /** Whether the pattern has a named group; without u and v, `\k` is the letter k otherwise. */
  readonly hasNames: boolean;
}

export type EscapePlace = "term" | "class";

const SYNTAX_CHARS = "^$\\.*+?()[]{}|/";
const SET_PUNCTUATORS = "&-!#%,:;<=>@`~";

/** `\d`, `\D`, `\s`, `\S`, `\w`, `\W`, `\p{…}` and `\P{…}`. The cursor is after the backslash at `start`. */
export function parseClassEscape(context: EscapeContext, start: number): ClassSet | undefined {
  const cursor: Cursor = context.cursor;
  const unit = cursor.peek();
  const letter = classLetter(unit);
  if (letter !== undefined) {
    cursor.position++;
    return { kind: "letter", letter, negated: unit < 0x61, ...cursor.rangeFrom(start) };
  }
  if (!cursor.points || !isOneOf(unit, "pP")) return undefined;
  cursor.position++;
  cursor.expect("{", "a property escape needs its name in braces, as in `\\p{Lu}`", start);
  const nameStart = cursor.position;
  while (!cursor.isNext("}")) {
    if (cursor.peek() < 0) cursor.failNext("this property escape has no closing brace", start);
    cursor.position++;
  }
  const expression = cursor.text.slice(nameStart, cursor.position);
  cursor.position++;
  const negated = unit === 0x50;
  const known =
    context.tables.property(expression) !== undefined ||
    (context.unicodeSets && context.tables.isStringProperty(expression));
  if (!known) cursor.fail(`\`${expression}\` is not a Unicode property that a pattern can name`, start);
  return { kind: "property", expression, negated, ...cursor.rangeFrom(start) };
}

function classLetter(unit: number): ClassLetter | undefined {
  if (isOneOf(unit, "dD")) return "d";
  if (isOneOf(unit, "sS")) return "s";
  if (isOneOf(unit, "wW")) return "w";
  return undefined;
}

/**
 * An escape that names one character. The cursor is after the backslash at `start`. Without u
 * and v, `\c` before anything but a letter is a backslash, and the `c` is read again.
 */
export function parseCharEscape(context: EscapeContext, place: EscapePlace, start: number): number {
  const cursor: Cursor = context.cursor;
  const unit = cursor.peek();
  if (unit < 0) cursor.failNext("a backslash needs a character after it", start);
  const control = CONTROLS.get(unit);
  if (control !== undefined) {
    cursor.position++;
    return control;
  }
  if (unit === 0x63 /* c */) return parseControlLetter(cursor, place, start);
  if (isDigit(unit)) return parseNumericEscape(cursor, start);
  if (unit === 0x78 /* x */) {
    cursor.position++;
    return cursor.takeHex(2) ?? unfinished(cursor, unit, "`\\x` needs two hexadecimal digits", start);
  }
  if (unit === 0x75 /* u */) {
    cursor.position++;
    return takeUnicodeEscape(cursor, cursor.points, start) ?? unfinished(cursor, unit, "`\\u` needs four hexadecimal digits, or a code point in braces", start);
  }
  if (cursor.points) return parseSyntaxEscape(context, place, start);
  if (unit === 0x6b /* k */ && context.hasNames) cursor.fail("`\\k` needs the name of a group, as in `\\k<name>`", start);
  return cursor.takeChar();
}

const CONTROLS: ReadonlyMap<number, number> = new Map([
  [0x66, 0x0c], // f
  [0x6e, 0x0a], // n
  [0x72, 0x0d], // r
  [0x74, 0x09], // t
  [0x76, 0x0b], // v
]);

function parseControlLetter(cursor: Cursor, place: EscapePlace, start: number): number {
  const letter = cursor.peek(1);
  const accepted = isLetter(letter) || (place === "class" && !cursor.points && (isDigit(letter) || letter === 0x5f));
  if (accepted) {
    cursor.position += 2;
    return letter & 0x1f;
  }
  if (cursor.points) cursor.failNext("`\\c` needs a letter after it", start, undefined, 1);
  return 0x5c;
}

/** `\0`, and without u and v the octal escapes and `\8`, `\9`. References are read before this. */
function parseNumericEscape(cursor: Cursor, start: number): number {
  const first = cursor.peek();
  if (first === 0x30 && !isDigit(cursor.peek(1))) {
    cursor.position++;
    return 0;
  }
  if (cursor.points) cursor.fail("with the flag u or v, a number after a backslash is a reference to a group that exists, or `\\0`", start, "write a character code as `\\x01`");
  if (!isOctalDigit(first)) {
    cursor.position++;
    return first;
  }
  let value = 0;
  for (let digits = 0; digits < 3 && isOctalDigit(cursor.peek()); digits++) {
    const next = value * 8 + (cursor.peek() - 0x30);
    if (next > 0xff) break;
    value = next;
    cursor.position++;
  }
  return value;
}

/** `uXXXX`, and with `points` also a pair of them and `u{X}`. The cursor is after the `u`. */
export function takeUnicodeEscape(cursor: Cursor, points: boolean, start: number): number | undefined {
  if (!points) return cursor.takeHex(4);
  if (cursor.take("{")) {
    let value = 0;
    let digits = 0;
    for (let digit = hexDigit(cursor.peek()); digit !== undefined; digit = hexDigit(cursor.peek())) {
      value = Math.min(value * 16 + digit, MAX_POINT + 1);
      digits++;
      cursor.position++;
    }
    if (digits === 0 || !cursor.take("}")) cursor.failNext("`\\u{…}` needs hexadecimal digits and a closing brace", start);
    if (value > MAX_POINT) cursor.fail("the largest code point is `\\u{10ffff}`", start);
    return value;
  }
  const high = cursor.takeHex(4);
  if (high === undefined || high < 0xd800 || high > 0xdbff) return high;
  const mark = cursor.mark();
  const low = cursor.take("\\u") ? cursor.takeHex(4) : undefined;
  const joined = low === undefined ? high : joinHalves(high, low);
  if (joined === high) cursor.reset(mark);
  return joined;
}

/** Without u and v an unfinished escape is its letter. */
function unfinished(cursor: Cursor, letter: number, message: string, start: number): number {
  if (cursor.points) cursor.failNext(message, start, undefined, cursor.countHex(4));
  return letter;
}

/** With u or v, only characters that have a meaning can be escaped by themselves. */
function parseSyntaxEscape(context: EscapeContext, place: EscapePlace, start: number): number {
  const cursor: Cursor = context.cursor;
  const unit = cursor.peek();
  const accepted =
    isOneOf(unit, SYNTAX_CHARS) ||
    (place === "class" && (context.unicodeSets ? isOneOf(unit, SET_PUNCTUATORS) : unit === 0x2d));
  const char = cursor.takeChar();
  if (!accepted) {
    const message = `with the flag u or v, \`\\${String.fromCodePoint(char)}\` is not an escape`;
    const help = "write the character without the backslash";
    // One engine accepts every character outside ASCII here.
    if (char > 0x7f) cursor.failUnsupported(message, start, help);
    cursor.fail(message, start, help);
  }
  return char;
}
