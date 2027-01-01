// What an operation that adds, removes or moves elements does to the positions of the
// elements of its array.

import { unreachable } from "../support/assert.ts";
import { END, type Index, isExact, mayEqual, ORIGIN, shiftTerm, term, type Term, termOf, UNKNOWN } from "./alias-index.ts";

/** `Edit` of `alias-ops.ts` with the positions of the state it runs in. */
export type Change =
  | { readonly kind: "append" }
  /** Up to `most` elements may have been appended. */
  | { readonly kind: "grow"; readonly most: number }
  | { readonly kind: "insert"; readonly at: Index; readonly count: number | null }
  | { readonly kind: "remove"; readonly at: Index; readonly count: number | null }
  | { readonly kind: "clear" }
  | { readonly kind: "truncate" }
  | { readonly kind: "reverse" }
  | { readonly kind: "permute" };

export const LAST_INDEX: Index = [term(END, 0)];

/** The operations after which a binding alias of an element can name another element, or none. */
export function movesElements(change: Change, index: Index): boolean {
  if (change.kind === "append" || change.kind === "grow") return false;
  return change.kind === "remove" && isLastOnly(change) ? mayEqual(index, LAST_INDEX) : true;
}

function isLastOnly({ at, count }: { readonly at: Index; readonly count: number | null }): boolean {
  const last = termOf(at, END);
  return count === 1 && last !== undefined && last.hi === 0;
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
      const { at, count } = change;
      const side = at.some((t) => t.base === END && t.hi < 0) ? "before" : sideOf(index, at, 1);
      if (side === "before") return count === null ? moveEnd(index, 0, Infinity) : moveEnd(index, count, count);
      return side === "unknown" || count === null ? UNKNOWN : moveStart(index, count);
    }
    case "remove": {
      const { at, count } = change;
      const side = isLastOnly(change) ? (isLastExactly(index) ? "inside" : "before") : isFirstOnly(change) ? (isFirstExactly(index) ? "inside" : "after") : sideOf(index, at, count ?? Infinity);
      if (side === "inside") return null;
      if (side === "before") return count === null ? moveEnd(index, -Infinity, 0) : moveEnd(index, -count, -count);
      return side === "unknown" || count === null ? UNKNOWN : moveStart(index, -count);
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

/** The end of the array moved away from the element by between `lo` and `hi` elements. */
function moveEnd(index: Index, lo: number, hi: number): Index {
  // The last element has the offset 0, so no offset is below it.
  return mapTerms(index, (t) => (t.base === END ? bounded(Math.max(t.lo + lo, 0), t.hi + hi) : t));
}

/** Elements before this one were added or removed. */
function moveStart(index: Index, by: number): Index {
  return mapTerms(index, (t) => (t.base === END ? t : shiftTerm(t, by)));
}

function bounded(lo: number, hi: number): Term | null {
  return hi === Infinity && lo === 0 ? null : { base: END, lo, hi: Math.max(lo, hi) };
}

function mapTerms(index: Index, map: (t: Term) => Term | null): Index {
  return index.flatMap((t) => map(t) ?? []);
}
