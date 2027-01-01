// What a call of a function does to the objects of its caller. The paths of a summary start
// at the parameters and captured variables of the function, at module-level bindings and
// cells, at its result, and at what these held before the call (`old`). A position in them
// is a constant or relative to a variable that is never assigned.

import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { PlaceStep } from "./alias-facts.ts";
import { ORIGIN, UNKNOWN } from "./alias-index.ts";
import { type Path, mapIndices, mergePaths, relate, type Root, samePath, sameSkeleton } from "./alias-paths.ts";
import type { Cause, Dup, State } from "./alias-state.ts";

export type Effect =
  /** The slot gets another value. */
  | "slot"
  /** Elements are appended to the array: none of the others moves. */
  | "append"
  /** Elements are removed or change their position. */
  | "move";

export interface SummaryWrite {
  readonly path: Path;
  readonly effect: Effect;
  /** The slot holds a number or a string. */
  readonly scalar: boolean;
  readonly span: Span;
}

/** The function writes an object, and `path` is another name for it that the caller may still use. */
export interface Demand {
  readonly path: Path;
  readonly span: Span;
  readonly cause: Cause;
}

export type Returned =
  /** No `return` has been reached. */
  | { readonly kind: "none" }
  | { readonly kind: "value" }
  | { readonly kind: "place"; readonly path: Path; readonly steps: readonly PlaceStep[] };

export interface Summary {
  readonly writes: readonly SummaryWrite[];
  /** Pairs that exist when the function returns. */
  readonly dups: readonly Dup[];
  readonly demands: readonly Demand[];
  /** The parameters of option type that the function gives a value where the argument is absent. */
  readonly filled: readonly LocalId[];
  /** Slots that have another value than before, whatever path the call took. */
  readonly replaced: readonly Path[];
  readonly returned: Returned;
}

export const EMPTY_SUMMARY: Summary = { writes: [], dups: [], demands: [], filled: [], replaced: [], returned: { kind: "none" } };

/** What a summary may say about the names of its function. */
export interface Exports {
  /** The caller knows the root. */
  isVisible(root: Root): boolean;
  /** The variable has one value as long as the function runs, and the caller can tell which. */
  isConstant(local: LocalId): boolean;
}

/** Keeps of the positions what means the same in the caller. */
export function exportPath(path: Path, exports: Exports): Path {
  return mapIndices(path, (index) => {
    const kept = index.filter(({ base }) => base < 0 || exports.isConstant(base as LocalId));
    return kept.length === index.length ? index : kept;
  });
}

/** The pairs and replaced slots of the state at the end of a function. */
export function exportState(state: State, exports: Exports): Pick<Summary, "dups" | "replaced"> {
  const dups: Dup[] = [];
  for (const { a, b, cause } of state.dups) {
    if (!exports.isVisible(a.root) || !exports.isVisible(b.root)) continue;
    const dup: Dup = { a: exportPath(a, exports), b: exportPath(b, exports), cause, when: null };
    if (!dups.some((other) => samePath(other.a, dup.a) && samePath(other.b, dup.b))) dups.push(dup);
  }
  return { dups, replaced: state.replaced.filter((path) => exports.isVisible(path.root)).map((path) => exportPath(path, exports)) };
}

/** A write as the caller sees it: positions in an array whose elements the function moves are unknown. */
export function exportWrite(write: SummaryWrite, moved: readonly Path[], exports: Exports): SummaryWrite {
  const path = mapIndices(exportPath(write.path, exports), (index, prefix) => {
    const fixed = index.filter((t) => t.base >= ORIGIN);
    if (moved.some((array) => relate(array, prefix()) !== null)) return UNKNOWN;
    return fixed.length === index.length ? index : fixed;
  });
  return { ...write, path };
}

/** One entry for writes that differ in positions only. */
export function addWrite(writes: SummaryWrite[], write: SummaryWrite): void {
  const at = writes.findIndex((other) => other.effect === write.effect && other.scalar === write.scalar && sameSkeleton(other.path, write.path));
  const own = writes[at];
  if (own === undefined) writes.push(write);
  else writes[at] = { ...own, path: mergePaths(own.path, write.path, true) ?? own.path };
}

export function addDemand(demands: Demand[], demand: Demand): void {
  if (!demands.some(({ path }) => samePath(path, demand.path))) demands.push(demand);
}

/**
 * Joins the summary of the last round into the new one where the two differ in positions
 * only, so that a recursive function reaches a fixpoint.
 */
export function widenSummary(before: Summary, next: Summary): Summary {
  const writes = [...before.writes];
  for (const write of next.writes) addWrite(writes, write);
  const dups = [...before.dups];
  for (const dup of next.dups) {
    const at = dups.findIndex(({ a, b }) => sameSkeleton(a, dup.a) && sameSkeleton(b, dup.b));
    const own = dups[at];
    if (own === undefined) dups.push(dup);
    else dups[at] = { a: mergePaths(own.a, dup.a, true) ?? own.a, b: mergePaths(own.b, dup.b, true) ?? own.b, cause: own.cause, when: null };
  }
  const demands: Demand[] = [...before.demands];
  for (const demand of next.demands) {
    const at = demands.findIndex(({ path }) => sameSkeleton(path, demand.path));
    const own = demands[at];
    if (own === undefined) demands.push(demand);
    else demands[at] = { ...own, path: mergePaths(own.path, demand.path, true) ?? own.path };
  }
  return { writes, dups, demands, filled: next.filled, replaced: next.replaced, returned: next.returned };
}

export function sameSummary(a: Summary, b: Summary): boolean {
  return (
    sameLists(a.writes, b.writes, (x, y) => x.effect === y.effect && x.scalar === y.scalar && samePath(x.path, y.path)) &&
    sameLists(a.dups, b.dups, (x, y) => samePath(x.a, y.a) && samePath(x.b, y.b)) &&
    sameLists(a.demands, b.demands, (x, y) => samePath(x.path, y.path)) &&
    sameLists(a.filled, b.filled, (x, y) => x === y) &&
    sameLists(a.replaced, b.replaced, samePath) &&
    sameReturned(a.returned, b.returned)
  );
}

function sameLists<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean {
  return a.length === b.length && a.every((x) => b.some((y) => same(x, y)));
}

function sameReturned(a: Returned, b: Returned): boolean {
  if (a.kind !== "place" || b.kind !== "place") return a.kind === b.kind;
  return samePath(a.path, b.path) && sameSteps(a.steps, b.steps);
}

/** The steps are of the same kinds and name the same fields; the positions of elements are free. */
export function sameSteps(a: readonly PlaceStep[], b: readonly PlaceStep[]): boolean {
  return (
    a.length === b.length &&
    a.every((step, i) => {
      const other = b[i];
      if (other === undefined || other.kind !== step.kind) return false;
      if (step.kind === "field" || step.kind === "variant") return other.kind === step.kind && other.name === step.name;
      return step.kind !== "tupleField" || (other.kind === "tupleField" && other.index === step.index);
    })
  );
}
