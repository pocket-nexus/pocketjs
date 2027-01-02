// Pairs that hold only when two positions are one.
//
// Such a pair comes from a comparison that says "can be equal": with `held` a name of
// `xs[i]`, the assignment `xs[i] = xs[j]` makes `held` a name of the new `xs[i]` only when
// `i` is `j`. The condition names one element of `array` by two positions. It is rewritten
// with every position of the state, so it goes on to name that element: an operation that
// removes the element by one of the two positions removes it by the other one too, and an
// assignment to one of them is an assignment to both.

import { type Change, changedIndex } from "./alias-edits.ts";
import { END, hull, type Index, mustEqual, sameTerms, widened, withTerm } from "./alias-index.ts";
import { compareSteps, isExactPath, isSameSlot, mergePaths, type Path, relate, samePath, upTo } from "./alias-paths.ts";

export interface Condition {
  readonly array: Path;
  readonly left: Index;
  readonly right: Index;
}

/** The condition without what it says relative to the last element; null when nothing is left. */
export function withoutEnd({ array, left, right }: Condition): Condition | null {
  return condition(array, withTerm(left, END, null), withTerm(right, END, null));
}

function condition(array: Path, left: Index, right: Index): Condition | null {
  return left.length === 0 || right.length === 0 ? null : { array, left, right };
}

/** The first step at which the paths are equal only when two positions are. */
export function conditionOf(a: Path, b: Path): Condition | null {
  let isSameArray = true;
  for (const [i, step] of a.steps.entries()) {
    const other = b.steps[i];
    if (other === undefined) return null;
    if (step.kind !== "elem" || other.kind !== "elem") {
      isSameArray &&= compareSteps(step, other) === "must";
      continue;
    }
    if (mustEqual(step.index, other.index)) continue;
    const found: Condition = { array: upTo(a, i), left: step.index, right: other.index };
    // The last elements of two arrays are not one position.
    return isSameArray ? condition(found.array, found.left, found.right) : withoutEnd(found);
  }
  return null;
}

export function sameCondition(a: Condition | null, b: Condition | null): boolean {
  if (a === null || b === null) return a === b;
  return sameTerms(a.left, b.left) && sameTerms(a.right, b.right) && samePath(a.array, b.array);
}

/**
 * The condition of a pair that holds under either of two. It keeps what both say of the
 * positions, so whichever of them holds, this one does. Null when that is nothing. `widen`
 * is for the head of a loop: the bounds that move go to infinity, so that the rounds end.
 */
export function mergeConditions(a: Condition | null, b: Condition | null, widen: boolean): Condition | null {
  if (a === null || b === null) return null;
  if (sameCondition(a, b)) return a;
  const array = mergePaths(a.array, b.array, widen);
  const merge = widen ? widened : hull;
  return array === null || !isExactPath(array) ? null : condition(array, merge(a.left, b.left), merge(a.right, b.right));
}

/** `b` is the slot `a` or below it in every execution in which the condition holds. */
export function containsWhen(a: Path, b: Path, when: Condition): boolean {
  if (a.root !== b.root || a.deep || a.steps.length > b.steps.length) return false;
  return a.steps.every((step, i) => {
    const other = b.steps[i];
    if (other === undefined) return false;
    if (compareSteps(step, other) === "must") return true;
    if (step.kind !== "elem" || other.kind !== "elem") return false;
    const known = isSameSlot(upTo(a, i), when.array) ? when : withoutEnd(when);
    return known !== null && ((mustEqual(step.index, known.left) && mustEqual(other.index, known.right)) || (mustEqual(step.index, known.right) && mustEqual(other.index, known.left)));
  });
}

/** The change removes the element the condition names, and the path leads to or through it. */
export function isRemoved(path: Path, array: Path, change: Change, when: Condition): boolean {
  const step = path.steps[array.steps.length];
  if (step?.kind !== "elem" || !isSameSlot(when.array, array) || !isSameSlot(upTo(path, array.steps.length), array)) return false;
  if (!mustEqual(step.index, when.left) && !mustEqual(step.index, when.right)) return false;
  return changedIndex(when.left, change) === null || changedIndex(when.right, change) === null;
}

/** The condition after a change of an array. */
export function changedCondition(when: Condition, array: Path, change: Change): Condition | null {
  if (relate(array, when.array) === null) return when;
  if (!isSameSlot(array, when.array)) return withoutEnd(when);
  const left = changedIndex(when.left, change);
  const right = changedIndex(when.right, change);
  return left === null || right === null ? null : condition(when.array, left, right);
}

export function mapCondition({ array, left, right }: Condition, map: (index: Index) => Index): Condition | null {
  return condition(array, map(left), map(right));
}
