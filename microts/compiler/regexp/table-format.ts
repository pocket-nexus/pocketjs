// The byte format of a pattern table, which the shared backtracking machine runs.
//
// A table is a header and a list of instructions. An instruction is one byte with its operands
// after it; a position in the table and a count take two bytes, the low one first, and every
// other operand one byte. The machine keeps the position in the text, a list of registers and a
// stack. The stack holds choices (an instruction and a position to go back to) and the old
// values of registers; "fail" undoes it down to the newest choice and goes on there. Each time
// it does is one retry, which counts against the limit of the target.

import {
  type CharSet, complement, EMPTY_SET, equalSets, forEachRange, LINE_ENDS, MAX_POINT, MAX_UNIT, rangeCount, SPACES,
} from "./sets.ts";

/**
 * The header: one byte of `HeaderFlag`, the number of registers, and the set of the characters
 * with which a match can start when the flag `start` is set.
 */
export const HeaderFlag = { anchored: 1, points: 2, start: 4 } as const;

export const Op = {
  /** The pattern has matched. */
  match: 0,
  /** char: one ASCII character. */
  char: 1,
  /** set: one character of the set. */
  set: 2,
  /** mode, min, max, set: from min to max characters of the set; see `RunMode`. */
  run: 3,
  /** to: pushes the choice `to` and goes on. */
  split: 4,
  /** to: pushes the next instruction as a choice and goes to `to`. */
  splitLazy: 5,
  /** to */
  jump: 6,
  /** register: stores the position. */
  save: 7,
  /** first, last: unsets these registers. */
  clear: 8,
  /** Each fails unless the position is the one it names. */
  textStart: 9,
  lineStart: 10,
  textEnd: 11,
  lineEnd: 12,
  /** folded: 1 when U+017F and U+212A are word characters. */
  wordBoundary: 13,
  noWordBoundary: 14,
  /** to: runs the instructions up to `lookEnd`; then goes to `to` at the old position, without their choices. */
  look: 15,
  /** to: as `look`; fails when `lookEnd` is reached, and goes to `to` when the instructions fail. */
  lookNot: 16,
  lookEnd: 17,
  /** folded, count, groups: the text of the first of the groups that is set. */
  reference: 18,
  /** folded, hole: run-time text. */
  hole: 19,
  /** counter: 0. */
  zero: 20,
  /** counter, mode, min, max, exit: another iteration at the next instruction, or `exit`, or both; see `LoopMode`. */
  loop: 21,
  /** counter: one more. */
  enter: 22,
  /** register, counter, min: fails when the position is the saved one and the count is above min. */
  notEmpty: 23,
  /** register: fails when the position is the saved one. */
  moved: 24,
  /** to: pushes a bar whose way is `to`, or a bar without a way when `to` is 0. */
  bar: 25,
  /** to: drops the newest bar and the choices above it, and goes to `to`. */
  commit: 26,
  /** to: as `commit`, and pushes a bar whose way is the next instruction at this position. */
  again: 27,
  /** counter, min, width: while the counter is above min, a failure comes back here `width` characters earlier. */
  giveBack: 28,
} as const;

// The stack of the machine holds choices, bars, bottoms of lookarounds and old values of
// registers. A failure goes back to the newest choice or bar with a way; a bar without a way is
// passed over. `commit` and `again` keep the old values above the bar for the choices below it.
//
// Above each choice the machine keeps one old value per register, the oldest, and none at all
// when the stack has no choice, bar or lookaround. So a loop that ends each iteration with
// `commit` or `again` needs the same room for any number of iterations.

/** Added to `char`, `set`, `run`, `reference` and `hole` inside a lookbehind: the text before the position. */
export const BACKWARD = 0x80;

export const RunMode = {
  /** As many as there are; fails back to one less each time. */
  giveBack: 0,
  /** As few as possible; fails back to one more each time. */
  lazy: 1,
  /** As many as there are, without a choice: another length cannot lead to a match. */
  keep: 2,
} as const;

export const LoopMode = {
  /** Pushes `exit` as a choice and runs an iteration. */
  greedy: 0,
  /** Pushes an iteration as a choice and goes to `exit`. */
  lazy: 1,
  /** Pushes a bar and runs an iteration: the way of the bar is `exit`, and below min it has none. */
  final: 2,
} as const;

/** The bound of a count without an upper one. */
export const NO_BOUND = 0xffff;
export const MAX_TABLE_BYTES = 0xffff;
export const MAX_REGISTERS = 0xff;
/** Run-time texts of one pattern; an instruction names one with a byte. */
export const MAX_HOLES = 0x100;

// ---- sets ---------------------------------------------------------------------------

/**
 * A set starts with one byte. Its low two bits are the bytes per bound of a range, or 0 for a
 * named set, whose number is in the bits above. Otherwise bit 2 says that the ranges are those
 * of the complement, and bit 3 that their count takes two bytes; the count and the ranges follow.
 */
export const SetFlag = { complement: 4, longCount: 8 } as const;

/** The named sets: number 0 is every character except line ends, and so on. */
export function namedSets(points: boolean): readonly CharSet[] {
  const top = points ? MAX_POINT : MAX_UNIT;
  return [complement(LINE_ENDS, top), SPACES, complement(SPACES, top), complement(EMPTY_SET, top)];
}

export function encodeSet(set: CharSet, points: boolean): readonly number[] {
  const named = namedSets(points).findIndex((other) => equalSets(other, set));
  if (named >= 0) return [named << 2];
  const plain = encodeRanges(set, 0);
  const inverted = encodeRanges(complement(set, points ? MAX_POINT : MAX_UNIT), SetFlag.complement);
  return inverted.length < plain.length ? inverted : plain;
}

function encodeRanges(set: CharSet, flags: number): number[] {
  const last = set[set.length - 1] ?? 0;
  const width = last <= 0xff ? 1 : last <= 0xffff ? 2 : 3;
  const count = rangeCount(set);
  const bytes = count > 0xff ? [width | flags | SetFlag.longCount, ...word(count)] : [width | flags, count];
  forEachRange(set, (first, end) => {
    for (const bound of [first, end]) for (let i = 0; i < width; i++) bytes.push((bound >> (8 * i)) & 0xff);
  });
  return bytes;
}

export function word(value: number): readonly [low: number, high: number] {
  return [value & 0xff, value >> 8];
}
