// Classes: `[…]` with the grammar of the flags u and none, and with the grammar of the flag v
// (nested classes, `&&`, `--`, `\q{…}`).

import { type Cursor, HOLE, isOneOf } from "./cursor.ts";
import type { PatternIssue } from "./issues.ts";
import { type EscapeContext, parseCharEscape, parseClassEscape } from "./parse-escape.ts";
import type { ClassSet } from "./syntax.ts";

export interface ClassContext extends EscapeContext {
  /** Accepted by the grammar and without a native form: reported when the whole pattern is valid. */
  readonly unsupported: PatternIssue[];
}

/** The cursor is after the `[` at `start`. */
export function parseClass(context: ClassContext, start: number, depth: number): ClassSet {
  return context.unicodeSets ? parseSetClass(context, start, depth, "open").set : parseRangeClass(context, start);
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

/** The texts of an operand that are not one character. */
interface SetTexts {
  /** ECMA-262: whether the operand can hold such a text, by its parts alone. */
  readonly may: boolean;
  /** What the engine of the guest records: whether it holds the empty text, and a longer one. */
  readonly empty: boolean;
  readonly long: boolean;
}
const NO_TEXTS: SetTexts = { may: false, empty: false, long: false };

interface SetOperand {
  readonly set: ClassSet;
  readonly texts: SetTexts;
}

/**
 * What stands directly before a nested class. The engine of the guest keeps it while it reads
 * the nested class, and takes the first character there for one more member after it.
 */
type Before = "open" | "class" | "range";

const DOUBLE_PUNCTUATORS = "&!#$%*+,.:;<=>?@^`~";
const SET_SYNTAX_CHARS = "()[]{}/-|";
const SEPARATE_OPERATIONS = "put each operation in brackets of its own, as in `[[a-z]--[aeiou]]`";
const ESCAPE_MEMBERS = "escape the characters that stand for themselves";

function parseSetClass(context: ClassContext, start: number, depth: number, entered: Before): SetOperand {
  const cursor: Cursor = context.cursor;
  if (depth > MAX_CLASS_DEPTH) cursor.fail(`classes are nested deeper than ${MAX_CLASS_DEPTH} levels`, start);
  const negated = cursor.take("^");
  const operands: SetOperand[] = [];
  let operator: "&&" | "--" | undefined;
  let before = entered;
  while (!cursor.take("]")) {
    failAtEnd(cursor, start);
    const next = cursor.isNext("&&") ? "&&" : cursor.isNext("--") ? "--" : undefined;
    if (next !== undefined) {
      const first = operands[0];
      const at = cursor.position;
      cursor.take(next);
      if (next === "&&" && cursor.isNext("&")) cursor.fail("with the flag v, `&&` cannot be followed by `&` in a class", cursor.position, "write `\\&` for the character");
      if (first === undefined) cursor.failUnsupported(`\`${next}\` needs a class or a character before it`, at, ESCAPE_MEMBERS);
      if (operator === undefined ? operands.length !== 1 || first.set.kind === "range" : operator !== next) {
        cursor.failUnsupported(`\`${next}\` cannot be mixed with other operations in one class`, at, SEPARATE_OPERATIONS);
      }
      if (operator === undefined && isLostOperation(entered, first.set)) {
        cursor.failUnsupported(
          `the JavaScript engine refuses \`${next}\` in this class, because the class stands after another class or a range`,
          at,
          "move the class with the operation to the front: `[[a&&b]\\w]` in place of `[\\w[a&&b]]`",
        );
      }
      operator = next;
      if (cursor.isNext("]")) cursor.failUnsupported(`\`${next}\` needs a class or a character after it`, at, ESCAPE_MEMBERS);
      operands.push(parseSetOperand(context, start, depth, "open"));
      continue;
    }
    if (operator !== undefined) {
      if (cursor.peek() === HOLE) cursor.failNext(`\`${operator}\` or the closing bracket is expected here`);
      cursor.failUnsupported(`\`${operator}\` or the closing bracket is expected here`, cursor.position, SEPARATE_OPERATIONS);
    }
    const operand = parseSetRange(context, start, depth, before);
    before = operand.set.kind === "char" ? "open" : operand.set.kind === "range" ? "range" : "class";
    operands.push(operand);
  }
  const range = cursor.rangeFrom(start);
  const texts = textsOf(operator, operands.map((operand) => operand.texts));
  if (negated && texts.may) refuseNegatedTexts(cursor, start, texts.long || (texts.empty && depth === 0));
  const sets = operands.map((operand) => operand.set);
  if (operator === undefined) return { set: { kind: "union", negated, items: sets, ...range }, texts };
  return { set: { kind: operator === "&&" ? "intersection" : "difference", negated, operands: sets, ...range }, texts };
}

/** Whether the engine of the guest takes the first operand for a second member, after which no operation can stand. */
function isLostOperation(entered: Before, first: ClassSet): boolean {
  switch (first.kind) {
    case "char":
      return entered !== "open";
    case "letter":
    case "property":
      return entered === "range";
    default:
      return false;
  }
}

function textsOf(operator: "&&" | "--" | undefined, parts: readonly SetTexts[]): SetTexts {
  if (operator === undefined) return { may: parts.some((part) => part.may), empty: parts.some((part) => part.empty), long: parts.some((part) => part.long) };
  if (operator === "&&") return { may: parts.every((part) => part.may), empty: parts.every((part) => part.empty), long: parts.every((part) => part.long) };
  const [first = NO_TEXTS, ...removed] = parts;
  return { ...first, empty: first.empty && !removed.some((part) => part.empty) };
}

/** `guestRefuses`: the engine of the guest finds the text as well; where it does not, it accepts the class. */
function refuseNegatedTexts(cursor: Cursor, start: number, guestRefuses: boolean): never {
  const message = "a negated class cannot hold texts of several characters, or the empty text";
  if (guestRefuses) cursor.fail(message, start);
  cursor.failUnsupported(message, start, "leave the texts out of the class");
}

/** One level of `[…]` is one level of recursion in the compiler. */
const MAX_CLASS_DEPTH = 200;

function parseSetRange(context: ClassContext, classStart: number, depth: number, before: Before): SetOperand {
  const cursor: Cursor = context.cursor;
  const first = parseSetOperand(context, classStart, depth, before);
  if (!cursor.isNext("-") || cursor.isNext("--")) return first;
  if (first.set.kind !== "char") cursor.fail("a range needs a character on both sides of the dash", first.set.start, "escape a dash that stands for itself: `\\-`");
  cursor.position++;
  const last = parseSetOperand(context, classStart, depth, "open").set;
  if (last.kind !== "char") cursor.fail("a range needs a character on both sides of the dash", first.set.start, "escape a dash that stands for itself: `\\-`");
  if (last.char < first.set.char) cursor.fail("the range ends before it starts", first.set.start);
  const range = cursor.rangeFrom(first.set.start);
  return { set: { kind: "range", first: first.set.char, last: last.char, ...range }, texts: NO_TEXTS };
}

function parseSetOperand(context: ClassContext, classStart: number, depth: number, before: Before): SetOperand {
  const cursor: Cursor = context.cursor;
  const start = cursor.position;
  failAtEnd(cursor, classStart);
  if (cursor.take("[")) return parseSetClass(context, start, depth + 1, before);
  if (cursor.take("\\")) {
    if (cursor.take("q")) return parseStrings(context, start);
    const set = parseClassEscape(context, start);
    return set === undefined ? { set: charEscapeItem(context, start), texts: NO_TEXTS } : propertyOperand(context, set);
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
  return { set: { kind: "char", char: cursor.takeChar(), ...cursor.rangeFrom(start) }, texts: NO_TEXTS };
}

function propertyOperand(context: ClassContext, set: ClassSet): SetOperand {
  if (set.kind !== "property" || !context.tables.isStringProperty(set.expression)) return { set, texts: NO_TEXTS };
  checkStringProperty(context, set);
  return { set, texts: { may: true, empty: false, long: true } };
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
  let empty = false;
  let long = false;
  let length = 0;
  const closeText = (): void => {
    if (length === 0) empty = true;
    if (length > 1) long = true;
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
  const may = empty || long;
  if (may) {
    context.unsupported.push({
      code: "MT2503",
      severity: "error",
      range,
      message: "a class that holds texts of several characters is not supported",
      help: "write the texts as alternatives outside the class: `(?:ab|c)`",
    });
  }
  return { set: { kind: "chars", chars, ...range }, texts: { may, empty, long } };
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
