// The step budget of a run: its limit, and what counts against it. The budget bounds the
// time of a run and the memory it takes.
//
// - A statement, a turn of a loop, a call and a comparison of a sort: one step each.
// - An operation that makes a sequence of n elements or a text of n code units: n steps
//   more. Where the result can be larger than the operands together, they are counted before
//   the operation runs, so what does not fit in the budget is not made. A text in the place
//   of a number, a bool or a literal of an enum has a bounded length and counts as one unit.
// - An operation that goes through n elements or n code units and makes none of them: n / 64
//   steps, because 64 of them take no longer than a statement. This includes a change of an
//   array in place: a value is immutable here, so the interpreter copies the array, and what
//   the program makes is the new elements alone. Text that is appended counts as made; the
//   text before it is shared.
//
// A reference, a move and a `clone` share the value, so they make nothing.

import { unreachable } from "../support/assert.ts";
import { trap } from "./interp-trap.ts";
import { arg } from "./interp-rt/op.ts";
import { expectIndex, expectItems, expectText, sameValueZero, type Value, valuesEqual } from "./interp-value.ts";
import type { RtOp } from "./rtops.ts";

export const DEFAULT_STEP_LIMIT = 20_000_000;

/**
 * What a program can hold in one array and in one text. An operation that is asked for more
 * traps in every run, whatever the budget is, so such a result is not counted.
 */
export const MOST_ELEMENTS = 2 ** 26;
export const MOST_UNITS = 2 ** 28;

/** Elements or code units that are gone through in one step. */
export const PASSED_PER_STEP = 64;

export class StepBudget {
  private made = 0;
  private passed = 0;

  constructor(private readonly limit: number) {}

  /** The steps since the last reset. */
  get used(): number {
    return this.made + Math.floor(this.passed / PASSED_PER_STEP);
  }

  reset(): void {
    this.made = 0;
    this.passed = 0;
  }

  /** Counts `n` steps: for a statement, or for `n` elements or code units that are made. */
  spend(n: number): void {
    this.made += n;
    this.check();
  }

  /** Counts `n` elements or code units that an operation goes through. */
  pass(n: number): void {
    this.passed += n;
    this.check();
  }

  private check(): void {
    if (this.used > this.limit) trap("step-limit", `the program runs for more than ${this.limit} steps`);
  }
}

/** The elements or code units a value has itself, without those of its parts. */
export function sizeOf(value: Value): number {
  if (typeof value === "string") return value.length;
  return typeof value === "object" && value.kind === "seq" ? value.items.length : 0;
}

/**
 * Counts what the text of a value has at most, and each of its parts. `separator`: the
 * length of the text between two elements. The budget ends the walk over a value whose
 * parts are shared so often that the text has no useful bound.
 */
export function spendText(value: Value, budget: StepBudget, separator = 1): void {
  if (typeof value === "string") return budget.spend(value.length);
  if (typeof value !== "object") return budget.spend(1);
  switch (value.kind) {
    case "seq":
      budget.spend(value.items.length * separator);
      for (const item of value.items) spendText(item, budget);
      return;
    case "struct":
    case "sum":
      for (const field of value.fields.values()) spendText(field, budget);
      return;
    case "union":
      return spendText(value.member, budget);
    case "some":
    case "newtype":
      return spendText(value.value, budget);
    case "unit":
    case "none":
    case "enum":
    case "unitref":
      return budget.spend(1);
    default:
      return unreachable(value, "value");
  }
}

/** Counts an operation before it runs. `args`: all operands; the changed one is the first. */
type Count = (args: readonly Value[], budget: StepBudget) => void;

const size = (args: readonly Value[], index: number): number => sizeOf(arg(args, index));
/** A count that an operand gives. */
const count = (args: readonly Value[], index: number): number => Math.max(0, expectIndex(arg(args, index)));

/** Goes through whole operands. */
const passes = (...operands: readonly number[]): Count => (args, budget) => {
  for (const operand of operands) budget.pass(size(args, operand));
};

/** Compares the elements with a value. The parts of both that are compared count. */
const searches = (isSame: (item: Value, value: Value, visit: () => void) => boolean): Count => (args, budget) => {
  const visit = (): void => budget.pass(1);
  for (const item of expectItems(arg(args, 0))) {
    visit();
    if (typeof item === "object") isSame(item, arg(args, 1), visit);
  }
};

const displays: Count = (args, budget) => {
  for (const value of args) spendText(value, budget);
};

/** What an operation makes that traps above `most`. */
const atMost = (most: number, made: number): number => (made > most ? 0 : made);

const pads: Count = (args, budget) => budget.spend(size(args, 2) === 0 ? size(args, 0) : atMost(MOST_UNITS, Math.max(size(args, 0), count(args, 1))));

/** Elements that are written to a rectangle whose width and height are operands. A row outside of the array takes time too. */
const writesRows = (width: number, height: number): Count => (args, budget) =>
  budget.spend(count(args, height) * (1 + Math.min(count(args, width), size(args, 0))));
const writes = (length: number): Count => (args, budget) => budget.spend(Math.min(count(args, length), size(args, 0)));

/**
 * The operations that need a rule of their own. Every other one counts the elements or code
 * units of its result after it has run: they are parts of its operands, so the memory for
 * them is at most that of the operands.
 */
const COUNTS: Readonly<Partial<Record<RtOp, Count>>> = {
  "seq.filled": (args, budget) => budget.spend(atMost(MOST_ELEMENTS, count(args, 0))),
  "seq.flat": (args, budget) => {
    const lists = expectItems(arg(args, 0));
    budget.pass(lists.length);
    for (const inner of lists) budget.spend(sizeOf(inner));
  },
  "seq.join": (args, budget) => spendText(arg(args, 0), budget, size(args, 1)),
  "seq.includes": searches(sameValueZero),
  "seq.indexOf": searches(valuesEqual),
  "seq.lastIndexOf": searches(valuesEqual),
  "seq.fillRange": (args, budget) => budget.spend(Math.max(0, Math.min(count(args, 2), size(args, 0)) - count(args, 1))),
  "seq.copyRange": writes(4),
  "seq.copyRangeWithin": writes(3),
  "seq.fillRect": writesRows(3, 4),
  "seq.copyRect": writesRows(6, 7),
  "seq.copyRectWithin": writesRows(5, 6),
  "seq.splice": (args, budget) => budget.spend(size(args, 3)),
  "val.equals": (args, budget) => void valuesEqual(arg(args, 0), arg(args, 1), () => budget.pass(1)),
  "text.format": displays,
  "text.append": ([, ...added], budget) => displays(added, budget),
  "host.log": displays,
  "text.repeat": (args, budget) => budget.spend(atMost(MOST_UNITS, size(args, 0) * count(args, 1))),
  "text.padStart": pads,
  "text.padEnd": pads,
  "text.replace": (args, budget) => budget.spend(replacedLength(args, 1)),
  "text.replaceAll": (args, budget) => budget.spend(replacedLength(args, Infinity)),
  "text.split": (args, budget) => budget.spend(size(args, 0)),
  "text.trim": passes(0),
  "text.trimStart": passes(0),
  "text.trimEnd": passes(0),
  "text.eq": passes(0),
  "text.compare": passes(0),
  "text.codePointCount": passes(0),
  "text.indexOf": passes(0),
  "text.lastIndexOf": passes(0),
  "text.includes": passes(0),
  "text.startsWith": passes(1),
  "text.endsWith": passes(1),
  "num.parseInt": passes(0),
  "num.parseFloat": passes(0),
  "num.fromString": passes(0),
};

/** Runs an operation that changes nothing and counts its steps. */
export function countPure(op: RtOp, args: readonly Value[], budget: StepBudget, run: () => Value): Value {
  const rule = COUNTS[op];
  rule?.(args, budget);
  const result = run();
  if (rule === undefined) budget.spend(sizeOf(result));
  return result;
}

/** Runs an operation that changes `target` and counts its steps. Its result is what it takes out. */
export function countUpdate<T extends { readonly result: Value }>(op: RtOp, target: Value, args: readonly Value[], budget: StepBudget, run: () => T): T {
  COUNTS[op]?.([target, ...args], budget);
  if (typeof target !== "string") budget.pass(sizeOf(target));
  const update = run();
  budget.spend(sizeOf(update.result));
  return update;
}

/**
 * The length of the result of `replace` and `replaceAll`, without making it: each match is
 * left out, and the patterns `$$`, `$&`, `` $` `` and `$'` of the replacement stand for other texts.
 */
function replacedLength(args: readonly Value[], most: number): number {
  const [text, from, to] = [expectText(arg(args, 0)), expectText(arg(args, 1)), expectText(arg(args, 2))];
  const { plain, whole, before, behind } = partsOf(to);
  let length = text.length;
  let found = text.indexOf(from);
  for (let matches = 0; found >= 0 && matches < most; matches++) {
    length += plain + (whole - 1) * from.length + before * found + behind * (text.length - found - from.length);
    const next = found + Math.max(1, from.length);
    // An empty text is found once behind the last code unit, and `indexOf` finds it there for every later start.
    found = next > text.length ? -1 : text.indexOf(from, next);
  }
  return length;
}

/** The code units of a replacement that stand for themselves, and how often it has the match, the text before it and the text behind it. */
function partsOf(replacement: string): { readonly plain: number; readonly whole: number; readonly before: number; readonly behind: number } {
  const parts = { plain: replacement.length, whole: 0, before: 0, behind: 0 };
  for (let i = replacement.indexOf("$"); i >= 0; i = replacement.indexOf("$", i)) {
    const pattern = replacement.charAt(i + 1);
    i += 2;
    if (pattern === "&") parts.whole++;
    else if (pattern === "`") parts.before++;
    else if (pattern === "'") parts.behind++;
    else if (pattern === "$") parts.plain++;
    else {
      // The dollar sign stands for itself.
      i--;
      continue;
    }
    parts.plain -= 2;
  }
  return parts;
}
