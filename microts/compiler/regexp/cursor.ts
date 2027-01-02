// Reads the text of a pattern. Every failed expectation of the grammar throws PatternError,
// which parsePattern catches: the guest refuses a pattern at its first error as well.

import type { PatternIssue } from "./issues.ts";
import { MAX_UNIT } from "./sets.ts";
import type { PatternText, TextRange } from "./syntax.ts";

export class PatternError extends Error {
  readonly issue: PatternIssue;

  constructor(issue: PatternIssue) {
    super(issue.message);
    this.issue = issue;
  }
}

/** What `peek` returns at the end of the text. */
export const END = -1;
/** What `peek` returns at a hole that has not been read: no production of the grammar accepts it. */
export const HOLE = -2;

export class Cursor {
  readonly text: string;
  /** Whether a character is a code point. */
  readonly points: boolean;
  /** The offset of the next unit. */
  position = 0;
  private readonly holes: PatternText["holes"];
  private nextHole = 0;

  constructor(source: PatternText, points: boolean) {
    this.text = source.text;
    this.holes = source.holes;
    this.points = points;
  }

  /** The unit `ahead` places after the next one, END, or HOLE when a hole stands at or before it. */
  peek(ahead = 0): number {
    const hole = this.holes[this.nextHole];
    if (hole !== undefined && hole.at <= this.position + ahead) return HOLE;
    return this.position + ahead < this.text.length ? this.text.charCodeAt(this.position + ahead) : END;
  }

  /** Whether the next units are those of `expected`. */
  isNext(expected: string): boolean {
    for (let i = 0; i < expected.length; i++) if (this.peek(i) !== expected.charCodeAt(i)) return false;
    return true;
  }

  /** Steps over `expected` when it comes next. */
  take(expected: string): boolean {
    if (!this.isNext(expected)) return false;
    this.position += expected.length;
    return true;
  }

  expect(expected: string, message: string, start = this.position): void {
    if (!this.take(expected)) this.failNext(message, start);
  }

  /** Reads one character as the text contains it. */
  takeChar(): number {
    const unit = this.peek();
    if (unit < 0) this.failNext("the pattern ends where a character is expected");
    this.position++;
    if (!this.points) return unit;
    const point = joinHalves(unit, this.peek());
    if (point > MAX_UNIT) this.position++;
    return point;
  }

  /** Reads exactly `count` hexadecimal digits, or nothing. */
  takeHex(count: number): number | undefined {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const digit = hexDigit(this.peek(i));
      if (digit === undefined) return undefined;
      value = value * 16 + digit;
    }
    this.position += count;
    return value;
  }

  /** How many hexadecimal digits come next, up to `most`. */
  countHex(most: number): number {
    let count = 0;
    while (count < most && hexDigit(this.peek(count)) !== undefined) count++;
    return count;
  }

  /** Reads the hole at this offset, when there is one, and returns its index. */
  takeHole(): number | undefined {
    if (this.peek() !== HOLE) return undefined;
    return this.nextHole++;
  }

  /** The state that `reset` restores. */
  mark(): readonly [position: number, nextHole: number] {
    return [this.position, this.nextHole];
  }

  reset([position, nextHole]: readonly [position: number, nextHole: number]): void {
    this.position = position;
    this.nextHole = nextHole;
  }

  rangeFrom(start: number): TextRange {
    return { start, end: this.position };
  }

  /** Reports a syntax error in the text read so far: from `start` up to the next unit, at least one unit wide. */
  fail(message: string, start = this.position, help?: string): never {
    this.refuse("MT2501", message, start, help);
  }

  /**
   * Reports that the unit `ahead` places after the next one is not what the grammar needs there.
   * When a hole stands in its place, the hole is the error.
   */
  failNext(message: string, start = this.position, help?: string, ahead = 0): never {
    if (this.peek(ahead) !== HOLE) this.fail(message, start, help);
    throw new PatternError({
      code: "MT2505",
      severity: "error",
      range: this.markFrom(start),
      message: "run-time text stands where the pattern needs a part of its own syntax",
      help: "put the escaped text where a character can stand, outside classes, counts, escapes and group names",
    });
  }

  /**
   * Refuses a form that ECMA-262 excludes and the engine of the guest accepts, or may accept:
   * engines give it different meanings.
   */
  failUnsupported(message: string, start: number, help: string): never {
    this.refuse("MT2503", message, start, help);
  }

  private refuse(code: "MT2501" | "MT2503", message: string, start: number, help: string | undefined): never {
    throw new PatternError({ code, severity: "error", range: this.markFrom(start), message, ...(help !== undefined ? { help } : {}) });
  }

  private markFrom(start: number): TextRange {
    return { start: Math.min(start, this.text.length), end: Math.min(Math.max(this.position, start + 1), this.text.length) };
  }
}

/** The code point of two halves of a pair; otherwise the first unit. */
export function joinHalves(high: number, low: number): number {
  if (high < 0xd800 || high > 0xdbff || low < 0xdc00 || low > 0xdfff) return high;
  return 0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00);
}

export function isDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39;
}

export function isOctalDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x37;
}

export function isLetter(unit: number): boolean {
  return (unit >= 0x41 && unit <= 0x5a) || (unit >= 0x61 && unit <= 0x7a);
}

export function hexDigit(unit: number): number | undefined {
  if (isDigit(unit)) return unit - 0x30;
  const lower = unit | 0x20;
  return unit > 0 && lower >= 0x61 && lower <= 0x66 ? lower - 0x61 + 10 : undefined;
}

/** Whether the unit is one of the characters of `chars`. */
export function isOneOf(unit: number, chars: string): boolean {
  return unit >= 0 && chars.includes(String.fromCharCode(unit));
}
