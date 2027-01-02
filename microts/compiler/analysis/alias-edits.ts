// What an operation that adds, removes or moves elements does to the positions of the
// elements of its array.

import { unreachable } from "../support/assert.ts";
import { END, type Index, isExact, mayEqual, ORIGIN, term, type Term, termOf, UNKNOWN } from "./alias-index.ts";

/** `Edit` of `alias-ops.ts` with the positions of the state it runs in. */
export type Change =
  | { readonly kind: "append" }
  /** Up to `most` elements may have been appended. */
  | { readonly kind: "grow"; readonly most: number }
  | { readonly kind: "insert"; readonly at: Index; readonly count: number | null }
  /**
   * Up to `count` elements from `at` on are removed: fewer where the array ends before.
   * `inserted` others take their place. `mayMiss`: nothing is removed when `at` is negative.
   */
  | { readonly kind: "remove"; readonly at: Index; readonly count: number | null; readonly inserted: number | null; readonly mayMiss: boolean }
  | { readonly kind: "clear" }
  | { readonly kind: "truncate" }
  | { readonly kind: "reverse" }
  | { readonly kind: "permute" };

export const LAST_INDEX: Index = [term(END, 0)];
export const REMOVE_LAST = { kind: "remove", at: LAST_INDEX, count: 1, inserted: 0, mayMiss: false } as const satisfies Change;
export const REMOVE_FIRST = { kind: "remove", at: [term(ORIGIN, 0)], count: 1, inserted: 0, mayMiss: false } as const satisfies Change;

/** The operations after which a binding alias of an element can name another element, or none. */
export function movesElements(change: Change, index: Index): boolean {
  if (change.kind === "append" || change.kind === "grow") return false;
  return change.kind === "remove" && isLastOnly(change) ? mayEqual(index, LAST_INDEX) : true;
}

function isLastOnly({ at, count }: { readonly at: Index; readonly count: number | null }): boolean {
  const last = termOf(at, END);
  return count === 1 && last !== undefined && isExact(last) && last.lo === 0;
}

/**
 * The position of an element after the change, as far as it is known. Null when the element
 * is no longer in the array. When it can have been removed the result holds for the case
 * that it was not.
 */
export function changedIndex(index: Index, change: Change): Index | null {
  switch (change.kind) {
    case "append":
      return moveEnd(index, 1, 1);
    case "grow":
      return moveEnd(index, 0, change.most);
    case "insert": {
      const most = change.count ?? Infinity;
      const added: Shift = { lo: change.count ?? 0, hi: most };
      return moved(index, change.at.some((t) => t.base === END && t.hi < 0) ? "before" : sideOf(index, change.at, 0), added, added);
    }
    case "remove": {
      const { at, count, inserted } = change;
      const most = count ?? Infinity;
      const side = isLastOnly(change) ? (isLastExactly(index) ? "inside" : "before") : isFirstOnly(change) ? (isFirstExactly(index) ? "inside" : "after") : sideOf(index, at, most);
      if (side === "inside") return null;
      const added: Shift = { lo: inserted ?? 0, hi: inserted ?? Infinity };
      // Behind the range every element of it was removed. Before it there can be fewer: the
      // array can end inside the range, and the distance of the range from the end tells how many it has.
      const end = termOf(at, END);
      const removed = (distance: number): number => Math.max(0, Math.min(most, distance + 1));
      const start = { lo: added.lo - most, hi: less(added.hi, change.mayMiss ? 0 : most) };
      return moved(index, side, start, { lo: added.lo - removed(end?.hi ?? Infinity), hi: less(added.hi, removed(end?.lo ?? -1)) });
    }
    case "clear":
      return null;
    case "truncate":
      return index.filter((t) => t.base !== END);
    case "reverse":
      return index.flatMap(({ base, lo, hi }): Term[] => (base === ORIGIN ? [{ base: END, lo, hi }] : base === END ? [{ base: ORIGIN, lo, hi }] : [])).sort((a, b) => a.base - b.base);
    case "permute":
      return UNKNOWN;
    default:
      return unreachable(change, "change");
  }
}

function isLastExactly(index: Index): boolean {
  const t = termOf(index, END);
  return t !== undefined && isExact(t) && t.lo === 0;
}

function isFirstExactly(index: Index): boolean {
  const t = termOf(index, ORIGIN);
  return t !== undefined && isExact(t) && t.lo === 0;
}

function isFirstOnly({ at, count }: { readonly at: Index; readonly count: number | null }): boolean {
  return count === 1 && isFirstExactly(at);
}

/** Where a position lies relative to the `count` positions from `at` on. */
function sideOf(index: Index, at: Index, count: number): "before" | "inside" | "after" | "unknown" {
  for (const t of index) {
    const from = termOf(at, t.base);
    if (from === undefined) continue;
    // The distance from `at`, towards the end of the array.
    const lo = t.base === END ? from.lo - t.hi : t.lo - from.hi;
    const hi = t.base === END ? from.hi - t.lo : t.hi - from.lo;
    if (hi < 0) return "before";
    if (lo >= count) return "after";
    if (lo >= 0 && hi < count) return "inside";
  }
  return "unknown";
}

/** How many elements were added on one side of an element: a number from `lo` to `hi`, negative for removed ones. */
interface Shift {
  readonly lo: number;
  readonly hi: number;
}

/**
 * The position of an element after a change on one side of it. `start`: what was added when
 * the change is before the element; `end`: when it is behind. Where the side is not known
 * the element has moved by either, or not at all.
 */
function moved(index: Index, side: "before" | "inside" | "after" | "unknown", start: Shift, end: Shift): Index {
  if (side === "before") return moveEnd(index, end.lo, end.hi);
  if (side === "after") return moveStart(index, start);
  return moveEnd(moveStart(index, withNone(start)), Math.min(end.lo, 0), Math.max(end.hi, 0));
}

function withNone({ lo, hi }: Shift): Shift {
  return { lo: Math.min(lo, 0), hi: Math.max(hi, 0) };
}

/** `a - b`, where an unknown number stays unknown. */
function less(a: number, b: number): number {
  return a === Infinity ? a : a - b;
}

/** The end of the array moved away from the element by between `lo` and `hi` elements. */
function moveEnd(index: Index, lo: number, hi: number): Index {
  // The last element has the offset 0, so no offset is below it.
  return mapTerms(index, (t) => (t.base === END ? bounded(Math.max(t.lo + lo, 0), t.hi + hi) : t));
}

/** Elements before this one were added. */
function moveStart(index: Index, { lo, hi }: Shift): Index {
  return mapTerms(index, (t) => (t.base === END ? t : lo === -Infinity && hi === Infinity ? null : { base: t.base, lo: t.lo + lo, hi: t.hi + hi }));
}

function bounded(lo: number, hi: number): Term | null {
  return hi === Infinity && lo === 0 ? null : { base: END, lo, hi: Math.max(lo, hi) };
}

function mapTerms(index: Index, map: (t: Term) => Term | null): Index {
  return index.flatMap((t) => map(t) ?? []);
}
