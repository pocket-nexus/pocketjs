// Sets of characters as sorted ranges. A character is a UTF-16 code unit in a pattern without
// the flags u and v, and a code point in a pattern with one of them.

/**
 * Inclusive ranges `[first, last, first, last, ...]` in ascending order, with a gap of at
 * least one character between two ranges. Equal sets have equal arrays.
 */
export type CharSet = readonly number[];

export const MAX_UNIT = 0xffff;
export const MAX_POINT = 0x10ffff;

export const EMPTY_SET: CharSet = [];

export function single(char: number): CharSet {
  return [char, char];
}

export function range(first: number, last: number): CharSet {
  return first <= last ? [first, last] : EMPTY_SET;
}

export function rangeCount(set: CharSet): number {
  return set.length >> 1;
}

/** Calls `visit` with each range in ascending order. */
export function forEachRange(set: CharSet, visit: (first: number, last: number) => void): void {
  for (let i = 0; i + 1 < set.length; i += 2) visit(at(set, i), at(set, i + 1));
}

/** The number of characters. */
export function sizeOf(set: CharSet): number {
  let size = 0;
  forEachRange(set, (first, last) => (size += last - first + 1));
  return size;
}

export function union(...sets: readonly CharSet[]): CharSet {
  const ranges: (readonly [number, number])[] = [];
  for (const set of sets) forEachRange(set, (first, last) => ranges.push([first, last]));
  ranges.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [first, last] of ranges) {
    const end = out[out.length - 1];
    if (end !== undefined && first <= end + 1) out[out.length - 1] = Math.max(end, last);
    else out.push(first, last);
  }
  return out;
}

/** The characters of `0 .. top` that are not in the set. */
export function complement(set: CharSet, top: number): CharSet {
  const out: number[] = [];
  let next = 0;
  forEachRange(set, (first, last) => {
    if (first > next && next <= top) out.push(next, Math.min(first - 1, top));
    next = last + 1;
  });
  if (next <= top) out.push(next, top);
  return out;
}

export function intersect(a: CharSet, b: CharSet): CharSet {
  const out: number[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const first = Math.max(at(a, i), at(b, j));
    const last = Math.min(at(a, i + 1), at(b, j + 1));
    if (first <= last) out.push(first, last);
    if (at(a, i + 1) < at(b, j + 1)) i += 2;
    else j += 2;
  }
  return out;
}

export function difference(a: CharSet, b: CharSet): CharSet {
  return intersect(a, complement(b, MAX_POINT));
}

export function isDisjoint(a: CharSet, b: CharSet): boolean {
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (Math.max(at(a, i), at(b, j)) <= Math.min(at(a, i + 1), at(b, j + 1))) return false;
    if (at(a, i + 1) < at(b, j + 1)) i += 2;
    else j += 2;
  }
  return true;
}

export function has(set: CharSet, char: number): boolean {
  let low = 0;
  let high = rangeCount(set) - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (char < at(set, 2 * mid)) high = mid - 1;
    else if (char > at(set, 2 * mid + 1)) low = mid + 1;
    else return true;
  }
  return false;
}

export function equalSets(a: CharSet, b: CharSet): boolean {
  return a.length === b.length && a.every((bound, i) => bound === b[i]);
}

/** Whether every character of `a` is in `b`. */
export function isSubset(a: CharSet, b: CharSet): boolean {
  return equalSets(intersect(a, b), a);
}

/** The only member, or undefined when there is none or more than one. */
export function onlyMember(set: CharSet): number | undefined {
  return set.length === 2 && set[0] === set[1] ? set[0] : undefined;
}

function at(set: CharSet, index: number): number {
  const bound = set[index];
  // The callers stay inside the array; a set has an even number of bounds.
  if (bound === undefined) throw new RangeError("range index outside the set");
  return bound;
}

// ---- the sets the language defines --------------------------------------------------

/** `\d` */
export const DIGITS: CharSet = range(0x30, 0x39);
/** `\w` without the folding of the flags i and u together. */
export const WORD_CHARS: CharSet = [0x30, 0x39, 0x41, 0x5a, 0x5f, 0x5f, 0x61, 0x7a];
/** `\s`: WhiteSpace and LineTerminator of ECMA-262. */
export const SPACES: CharSet = [
  0x09, 0x0d, 0x20, 0x20, 0xa0, 0xa0, 0x1680, 0x1680, 0x2000, 0x200a, 0x2028, 0x2029, 0x202f, 0x202f, 0x205f, 0x205f,
  0x3000, 0x3000, 0xfeff, 0xfeff,
];
/** LineTerminator: what `.` leaves out without the flag s, and what `^` and `$` see with the flag m. */
export const LINE_ENDS: CharSet = [0x0a, 0x0a, 0x0d, 0x0d, 0x2028, 0x2029];

export const HIGH_HALVES: CharSet = range(0xd800, 0xdbff);
export const LOW_HALVES: CharSet = range(0xdc00, 0xdfff);
export const HALVES: CharSet = range(0xd800, 0xdfff);
