// Classes: `[…]` with the grammar of the flags u and none, and with the grammar of the flag v
// (nested classes, `&&`, `--`, `\q{…}`).

import { type Cursor, isOneOf } from "./cursor.ts";
import type { PatternIssue } from "./issues.ts";
import { type EscapeContext, parseCharEscape, parseClassEscape } from "./parse-escape.ts";
import type { ClassSet } from "./syntax.ts";

export interface ClassContext extends EscapeContext {
  /** Accepted by the grammar and without a native form: reported when the whole pattern is valid. */
  readonly unsupported: PatternIssue[];
}

/** The cursor is after the `[` at `start`. */
export function parseClass(context: ClassContext, start: number, depth: number): ClassSet {
  return context.unicodeSets ? parseSetClass(context, start, depth).set : parseRangeClass(context, start);
}

// ---- without v ----------------------------------------------------------------------

function parseRangeClass(context: ClassContext, start: number): ClassSet {
  const cursor: Cursor = context.cursor;
  const negated = cursor.take("^");
  const items: ClassSet[] = [];
  while (!cursor.take("]")) {
    const first = parseRangeAtom(context, start);
    const dash = cursor.position;
    // A dash before the closing bracket is a character, and is read as the next item.
    if (!cursor.isNext("-") || cursor.peek(1) === 0x5d) {
      items.push(first);
      continue;
    }
    cursor.position++;
    const last = parseRangeAtom(context, start);
    const between = cursor.rangeFrom(first.start);
    if (first.kind === "char" && last.kind === "char") {
      if (last.char < first.char) cursor.fail("the range ends before it starts", first.start);
      items.push({ kind: "range", first: first.char, last: last.char, ...between });
    } else {
      if (cursor.points) cursor.fail("with the flag u, a class such as `\\d` cannot be the end of a range", first.start, "escape the dash: `\\-`");
      items.push(first, { kind: "char", char: 0x2d, start: dash, end: dash + 1 }, last);
    }
  }
  return { kind: "union", negated, items, ...cursor.rangeFrom(start) };
}

function parseRangeAtom(context: ClassContext, classStart: number): ClassSet {
  const cursor: Cursor = context.cursor;
  const start = cursor.position;
  failAtEnd(cursor, classStart);
  if (!cursor.take("\\")) return { kind: "char", char: cursor.takeChar(), ...cursor.rangeFrom(start) };
  return parseClassEscape(context, start) ?? charEscapeItem(context, start);
}

function charEscapeItem(context: ClassContext, start: number): ClassSet & { readonly kind: "char" } {
  const cursor: Cursor = context.cursor;
  const char = cursor.take("b") ? 0x08 : parseCharEscape(context, "class", start);
  return { kind: "char", char, ...cursor.rangeFrom(start) };
}

function failAtEnd(cursor: Cursor, classStart: number): void {
  if (cursor.peek() === -1) cursor.fail("this class has no closing bracket", classStart);
}

// ---- with v -------------------------------------------------------------------------

interface SetOperand {
  readonly set: ClassSet;
  /** Whether the operand can match a text that is not one character. */
  readonly strings: boolean;
}

const DOUBLE_PUNCTUATORS = "&!#$%*+,.:;<=>?@^`~";
const SET_SYNTAX_CHARS = "()[]{}/-|";

function parseSetClass(context: ClassContext, start: number, depth: number): SetOperand {
  const cursor: Cursor = context.cursor;
  if (depth > MAX_CLASS_DEPTH) cursor.fail(`classes are nested deeper than ${MAX_CLASS_DEPTH} levels`, start);
  const negated = cursor.take("^");
  const operands: SetOperand[] = [];
  let operator: "&&" | "--" | undefined;
  while (!cursor.take("]")) {
    failAtEnd(cursor, start);
    const next = cursor.isNext("&&") ? "&&" : cursor.isNext("--") ? "--" : undefined;
    if (next !== undefined) {
      const first = operands[0];
      const at = cursor.position;
      cursor.take(next);
      if (first === undefined) cursor.failUnsupported(`\`${next}\` needs a class or a character before it`, at, "escape the characters that stand for themselves");
      if (operator === undefined ? operands.length !== 1 || first.set.kind === "range" : operator !== next) {
        cursor.failUnsupported(`\`${next}\` cannot be mixed with other operations in one class`, at, "put each operation in brackets of its own, as in `[[a-z]--[aeiou]]`");
      }
      operator = next;
      if (cursor.isNext("]")) cursor.failUnsupported(`\`${next}\` needs a class or a character after it`, at, "escape the characters that stand for themselves");
      operands.push(parseSetOperand(context, start, depth));
      continue;
    }
    if (operator !== undefined) cursor.failUnsupported(`\`${operator}\` or the closing bracket is expected here`, cursor.position, "put each operation in brackets of its own, as in `[[a-z]--[aeiou]]`");
    operands.push(parseSetRange(context, start, depth));
  }
  const range = cursor.rangeFrom(start);
  const sets = operands.map((operand) => operand.set);
  const strings =
    operator === undefined ? operands.some((operand) => operand.strings)
    : operator === "&&" ? operands.every((operand) => operand.strings)
    : operands[0]?.strings === true;
  if (negated && strings) cursor.fail("a negated class cannot hold texts of several characters", start);
  if (operator === undefined) return { set: { kind: "union", negated, items: sets, ...range }, strings };
  return { set: { kind: operator === "&&" ? "intersection" : "difference", negated, operands: sets, ...range }, strings };
}

/** One level of `[…]` is one level of recursion in the compiler. */
const MAX_CLASS_DEPTH = 200;

function parseSetRange(context: ClassContext, classStart: number, depth: number): SetOperand {
  const cursor: Cursor = context.cursor;
  const first = parseSetOperand(context, classStart, depth);
  if (!cursor.isNext("-") || cursor.isNext("--")) return first;
  if (first.set.kind !== "char") cursor.fail("a range needs a character on both sides of the dash", first.set.start, "escape a dash that stands for itself: `\\-`");
  cursor.position++;
  const last = parseSetOperand(context, classStart, depth).set;
  if (last.kind !== "char") cursor.fail("a range needs a character on both sides of the dash", first.set.start, "escape a dash that stands for itself: `\\-`");
  if (last.char < first.set.char) cursor.fail("the range ends before it starts", first.set.start);
  const range = cursor.rangeFrom(first.set.start);
  return { set: { kind: "range", first: first.set.char, last: last.char, ...range }, strings: false };
}

function parseSetOperand(context: ClassContext, classStart: number, depth: number): SetOperand {
  const cursor: Cursor = context.cursor;
  const start = cursor.position;
  failAtEnd(cursor, classStart);
  if (cursor.take("[")) return parseSetClass(context, start, depth + 1);
  if (cursor.take("\\")) {
    if (cursor.take("q")) return parseStrings(context, start);
    const set = parseClassEscape(context, start);
    return set === undefined ? { set: charEscapeItem(context, start), strings: false } : propertyOperand(context, set);
  }
  const unit = cursor.peek();
  if (isOneOf(unit, SET_SYNTAX_CHARS)) {
    const text = String.fromCharCode(unit);
    cursor.fail(`with the flag v, \`${text}\` in a class is part of its syntax`, start, `write \`\\${text}\` for the character`);
  }
  if (unit === cursor.peek(1) && isOneOf(unit, DOUBLE_PUNCTUATORS)) {
    const text = String.fromCharCode(unit);
    cursor.fail(`with the flag v, \`${text}${text}\` in a class is reserved`, start, `write \`\\${text}\` for each character`);
  }
  return { set: { kind: "char", char: cursor.takeChar(), ...cursor.rangeFrom(start) }, strings: false };
}

function propertyOperand(context: ClassContext, set: ClassSet): SetOperand {
  const strings = set.kind === "property" && context.tables.isStringProperty(set.expression);
  if (strings) checkStringProperty(context, set);
  return { set, strings };
}

/** A property of strings cannot be negated, and has no native form. Also called for `\p` outside a class. */
export function checkStringProperty(context: ClassContext, set: ClassSet & { readonly kind: "property" }): void {
  if (set.negated) context.cursor.fail("a property of texts cannot be negated", set.start);
  context.unsupported.push({
    code: "MT2503",
    severity: "error",
    range: { start: set.start, end: set.end },
    message: `\`${set.expression}\` is a property of texts of several characters, which is not supported`,
    help: "write a property of single characters, such as `\\p{Emoji_Presentation}`, or the texts as alternatives: `(?:ab|c)`",
  });
}

/** `\q{abc|d}`: the cursor is after the `q`. */
function parseStrings(context: ClassContext, start: number): SetOperand {
  const cursor: Cursor = context.cursor;
  cursor.expect("{", "`\\q` needs its texts in braces, as in `\\q{ab|c}`", start);
  const chars: number[] = [];
  let strings = false;
  let length = 0;
  const closeText = (): void => {
    if (length !== 1) strings = true;
    length = 0;
  };
  while (!cursor.take("}")) {
    if (cursor.peek() === -1) cursor.fail("this list of texts has no closing brace", start);
    if (cursor.take("|")) {
      closeText();
      continue;
    }
    const at = cursor.position;
    const item = parseSetChar(context, at);
    chars.push(item);
    length++;
  }
  closeText();
  const range = cursor.rangeFrom(start);
  if (strings) {
    context.unsupported.push({
      code: "MT2503",
      severity: "error",
      range,
      message: "a class that holds texts of several characters is not supported",
      help: "write the texts as alternatives outside the class: `(?:ab|c)`",
    });
  }
  return { set: { kind: "chars", chars, ...range }, strings };
}

/** A single character of `\q{…}`. */
function parseSetChar(context: ClassContext, start: number): number {
  const cursor: Cursor = context.cursor;
  if (cursor.take("\\")) return charEscapeItem(context, start).char;
  const unit = cursor.peek();
  if (isOneOf(unit, SET_SYNTAX_CHARS)) cursor.fail(`with the flag v, \`${String.fromCharCode(unit)}\` in a class is part of its syntax`, start);
  if (unit === cursor.peek(1) && isOneOf(unit, DOUBLE_PUNCTUATORS)) cursor.fail(`with the flag v, \`${String.fromCharCode(unit).repeat(2)}\` in a class is reserved`, start);
  return cursor.takeChar();
}
