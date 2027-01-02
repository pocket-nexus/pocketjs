// Where a slot is after a change of an array on its path.

import { type Change, changedIndex } from "./alias-edits.ts";
import { END, type Index, mustEqual, sameTerms, shiftTerm, term, termOf, UNKNOWN, withTerm } from "./alias-index.ts";
import { type Path, relate, type Step } from "./alias-paths.ts";

/** Where a slot is when the write at `index` has appended an element; null when it did not exist. */
export function appendedPath(path: Path, array: Path, index: Index): Path | null {
  const at = array.steps.length;
  const step = path.steps[at];
  const relation = step?.kind !== "elem" ? null : relate({ root: path.root, steps: path.steps.slice(0, at), deep: false }, array);
  if (step?.kind !== "elem" || relation === null) return path;
  // The path can lead through another array, which has not grown.
  if (!relation.must) return changedPath(path, array, { kind: "grow", most: 1 });
  const written = mustEqual(step.index, index);
  const end = termOf(step.index, END);
  if (written && end !== undefined) return null;
  const next = written ? withTerm(step.index, END, term(END, 0)) : end === undefined ? step.index : withTerm(step.index, END, shiftTerm(end, 1));
  return { ...path, steps: path.steps.map((other, i): Step => (i === at ? { kind: "elem", index: next } : other)) };
}

/** Where a slot is after the change of an array; null when its element has been removed. */
export function changedPath(path: Path, array: Path, change: Change): Path | null {
  if (path.root !== array.root) return path;
  let steps: Step[] | null = null;
  for (let i = array.steps.length; i < path.steps.length; i++) {
    const step = path.steps[i];
    if (step?.kind !== "elem") {
      if (array.deep) continue;
      break;
    }
    const relation = relate({ root: path.root, steps: path.steps.slice(0, i), deep: false }, array);
    if (relation !== null) {
      const index = relation.must ? changedIndex(step.index, change) : change.kind === "append" ? changedIndex(step.index, { kind: "grow", most: 1 }) : change.kind === "grow" ? changedIndex(step.index, change) : UNKNOWN;
      if (index === null) return null;
      if (!sameTerms(index, step.index)) (steps ??= [...path.steps])[i] = { kind: "elem", index };
    }
    if (!array.deep) break;
  }
  return steps === null ? path : { ...path, steps };
}
