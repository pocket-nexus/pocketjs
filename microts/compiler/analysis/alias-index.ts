// Symbolic positions in arrays.
//
// An index is a conjunction of terms. Each term states the position relative to one base:
// the constant 0, the current value of an integer variable, or the last element of the
// array the index belongs to. All terms of an index hold at the same time: after
// `let j = i - 1` the element `xs[i]` has the terms `i + 0` and `j + 1`. A term has an
// interval of offsets, which is one number except after a loop. An index without terms is
// unknown: one fixed element, of which nothing is known.
//
// The terms describe the current state of the program. An assignment to a variable and an
// operation that moves elements rewrite them, so two indices of one state compare.

import type { LocalId } from "../support/ids.ts";

/** The constant 0. */
export const ORIGIN = -1;
/** The last element; the offset counts towards the front. */
export const END = -2;
/** `ORIGIN`, `END` or the id of an integer variable. */
export type IndexBase = number;

export interface Term {
  readonly base: IndexBase;
  /** Inclusive. For `END` the position is `length - 1 - offset`. */
  readonly lo: number;
  readonly hi: number;
}

/** In the order of `base`, one term per base. */
export type Index = readonly Term[];

export const UNKNOWN: Index = [];

export function term(base: IndexBase, offset: number): Term {
  return { base, lo: offset, hi: offset };
}

export function indexOf(...terms: readonly Term[]): Index {
  return [...terms].sort((a, b) => a.base - b.base);
}

export function termOf(index: Index, base: IndexBase): Term | undefined {
  return index.find((t) => t.base === base);
}

export function isExact({ lo, hi }: Term): boolean {
  return lo === hi;
}

export function atLeast(value: number): Index {
  return [{ base: ORIGIN, lo: value, hi: Infinity }];
}

/**
 * The value of a variable on a path that it takes only with such a value. Where no value is
 * left the path never runs, and the index stays as it is.
 */
export function bounded(index: Index, { kind, value }: { readonly kind: "least" | "most" | "not"; readonly value: number }): Index {
  const { lo, hi } = termOf(index, ORIGIN) ?? { lo: -Infinity, hi: Infinity };
  const next: Term = {
    base: ORIGIN,
    lo: kind === "least" ? Math.max(lo, value) : kind === "not" && lo === value ? lo + 1 : lo,
    hi: kind === "most" ? Math.min(hi, value) : kind === "not" && hi === value ? hi - 1 : hi,
  };
  return next.lo > next.hi || (next.lo === -Infinity && next.hi === Infinity) ? index : withTerm(index, ORIGIN, next);
}

/** The position is not below 0. Also for the last element: where the array is empty there is none. */
export function isNotNegative(index: Index): boolean {
  return index.some((t) => (t.base === ORIGIN ? t.lo >= 0 : t.base === END && t.hi <= 0));
}

/**
 * The element at a position that counts from the end of the array when it is negative
 * (`xs.at(i)`, the start of `splice`). Unknown unless the sign is known.
 */
export function fromEitherEnd(index: Index): Index {
  if (isNotNegative(index)) return index;
  const at = termOf(index, ORIGIN);
  return at !== undefined && at.hi < 0 ? [{ base: END, lo: -1 - at.hi, hi: -1 - at.lo }] : UNKNOWN;
}

/** Both indices are the same position in every execution. */
export function mustEqual(a: Index, b: Index): boolean {
  return a.some((t) => {
    const u = termOf(b, t.base);
    return u !== undefined && isExact(t) && isExact(u) && t.lo === u.lo;
  });
}

/** The indices can be the same position. */
export function mayEqual(a: Index, b: Index): boolean {
  return a.every((t) => {
    const u = termOf(b, t.base);
    return u === undefined || (t.lo <= u.hi && u.lo <= t.hi);
  });
}

/** The index `a` allows each position that `b` allows. An equal term is not enough: each other term of `a` is a statement too. */
export function includes(a: Index, b: Index): boolean {
  if (a.length > b.length) return false;
  // Both are in the order of the bases: a position can have a term for each counter of a long function.
  let at = 0;
  for (const t of a) {
    while ((b[at]?.base ?? Infinity) < t.base) at++;
    const u = b[at];
    if (u === undefined || u.base !== t.base || u.lo < t.lo || u.hi > t.hi) return false;
  }
  return true;
}

export function sameTerms(a: Index, b: Index): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]?.base !== b[i]?.base || a[i]?.lo !== b[i]?.lo || a[i]?.hi !== b[i]?.hi) return false;
  return true;
}

export function sameBases(a: Index, b: Index): boolean {
  return a.length === b.length && a.every((t, i) => t.base === b[i]?.base);
}

/** Replaces the term of a base; null removes it. */
export function withTerm(index: Index, base: IndexBase, next: Term | null): Index {
  const rest = index.filter((t) => t.base !== base);
  return next === null ? rest : indexOf(...rest, next);
}

export function shiftTerm({ base, lo, hi }: Term, by: number): Term {
  return { base, lo: lo + by, hi: hi + by };
}

/** What holds for both indices. */
export function hull(a: Index, b: Index): Index {
  return merged(a, b, (t, u) => ({ base: t.base, lo: Math.min(t.lo, u.lo), hi: Math.max(t.hi, u.hi) }));
}

/** `hull`, with a bound that moved since `old` taken to infinity, so that a loop reaches a fixpoint. */
export function widened(old: Index, next: Index): Index {
  return merged(old, next, (t, u) => ({ base: t.base, lo: u.lo < t.lo ? -Infinity : t.lo, hi: u.hi > t.hi ? Infinity : t.hi }));
}

/** One term for each base that both indices have. The first index when that changes nothing. */
function merged(a: Index, b: Index, both: (a: Term, b: Term) => Term): Index {
  if (a === b) return a;
  const out: Term[] = [];
  let isSame = true;
  let at = 0;
  for (const t of a) {
    while ((b[at]?.base ?? Infinity) < t.base) at++;
    const u = b[at];
    const next = u?.base === t.base ? both(t, u) : null;
    const isOwn = next !== null && next.lo === t.lo && next.hi === t.hi;
    if (next !== null) out.push(isOwn ? t : next);
    isSame &&= isOwn;
  }
  return isSame ? a : out;
}

/**
 * The index after the assignment `local = value`, where `value` is known before it. An
 * index that shares an exact base with the value is also known relative to `local`.
 */
export function afterAssignment(index: Index, local: LocalId, value: Index): Index {
  const own = termOf(index, local);
  const step = termOf(value, local);
  if (step !== undefined && isExact(step)) return own === undefined ? index : withTerm(index, local, shiftTerm(own, -step.lo));
  const rest = own === undefined ? index : withTerm(index, local, null);
  const shared = value.find((t) => t.base !== END && isExact(t) && termOf(rest, t.base) !== undefined);
  const at = shared === undefined ? undefined : termOf(rest, shared.base);
  return shared === undefined || at === undefined ? rest : withTerm(rest, local, { base: local, lo: at.lo - shared.lo, hi: at.hi - shared.lo });
}
