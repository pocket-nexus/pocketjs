// What a call of a function does to the objects of its caller. The paths of a summary start
// at the parameters and captured variables of the function, at module-level bindings and
// cells, at its result, and at what these held before the call (`old`). A position in them
// is a constant or relative to a variable that is never assigned.

import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { MANY_ENTRIES, withoutCovered } from "./alias-cover.ts";
import type { PlaceStep } from "./alias-facts.ts";
import { ORIGIN, UNKNOWN } from "./alias-index.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { contains, hashPath, type Path, mapIndices, mergePaths, PathPairs, relate, type Root, samePath } from "./alias-paths.ts";
import { type Cause, type Dup, hashPair, limited, WidenedPairs } from "./alias-pairs.ts";
import type { State } from "./alias-state.ts";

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
  /** What the function reads, itself or in a function it calls. A place it returns is none. */
  readonly reads: readonly Path[];
  /** The places the function passes on or returns: they have to hold their objects, whoever reads them. */
  readonly passed: readonly Path[];
  /** Pairs that exist when the function returns. */
  readonly dups: readonly Dup[];
  readonly demands: readonly Demand[];
  /** The parameters of option type that the function gives a value where the argument is absent. */
  readonly filled: readonly LocalId[];
  /** Slots that have another value than before, whatever path the call took. */
  readonly replaced: readonly Path[];
  readonly returned: Returned;
}

export const EMPTY_SUMMARY: Summary = { writes: [], reads: [], passed: [], dups: [], demands: [], filled: [], replaced: [], returned: { kind: "none" } };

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
  const found = new PathPairs();
  for (const { a, b, cause } of state.dups) {
    if (!exports.isVisible(a.root) || !exports.isVisible(b.root)) continue;
    const dup: Dup = { a: exportPath(a, exports), b: exportPath(b, exports), cause, when: null };
    if (found.add(dup.a, dup.b)) dups.push(dup);
  }
  return { dups, replaced: state.replaced.filter((path) => exports.isVisible(path.root)).map((path) => exportPath(path, exports)) };
}

/** A path at some point of the function as the caller sees it: positions in an array whose elements the function moves are unknown. */
export function exportAccess(path: Path, moved: readonly Path[], exports: Exports): Path {
  return mapIndices(exportPath(path, exports), (index, prefix) => {
    const fixed = index.filter((t) => t.base >= ORIGIN);
    if (moved.some((array) => relate(array, prefix()) !== null)) return UNKNOWN;
    return fixed.length === index.length ? index : fixed;
  });
}

/** The paths without those that another one of the list stands for. */
export function readsOf(all: readonly Path[], paths: PathSpace): readonly Path[] {
  return withoutCovered(all.map((path) => ({ path })), paths, "reads").map(({ path }) => path);
}

/** The writes without those that another one with the same effect stands for. */
export function writesOf(all: readonly SummaryWrite[], paths: PathSpace): readonly SummaryWrite[] {
  const byEffect = EFFECTS.flatMap((effect) => [true, false].map((scalar) => all.filter((write) => write.effect === effect && write.scalar === scalar)));
  return byEffect.flatMap((writes) => withoutCovered(writes, paths, "writes"));
}

const EFFECTS: readonly Effect[] = ["slot", "append", "move"];

/** The demands as they are, or those left when their paths are made shorter because there are many. */
export function demandsOf(all: readonly Demand[], paths: PathSpace): readonly Demand[] {
  return all.length < MANY_ENTRIES ? all : withoutCovered(all, paths, "writes");
}

export function addDemand(demands: Demand[], demand: Demand): void {
  if (!demands.some(({ path }) => samePath(path, demand.path))) demands.push(demand);
}

/**
 * Joins the summary of the last round into the new one where the two differ in positions
 * only, so that a recursive function reaches a fixpoint.
 */
export function widenSummary(before: Summary, next: Summary, paths: PathSpace): Summary {
  const writes = writesOf([...before.writes, ...next.writes], paths);
  const reads = readsOf([...before.reads, ...next.reads], paths);
  const passed = readsOf([...before.passed, ...next.passed], paths);
  const pairs = new WidenedPairs(before.dups);
  for (const dup of next.dups) pairs.add(dup);
  const demands = withoutCovered([...before.demands, ...next.demands], paths, "writes");
  // A slot is replaced on every path only when each round has found that.
  const replaced = next.replaced.filter((path) => before.replaced.some((slot) => contains(slot, path)));
  return { writes, reads, passed, dups: limited(pairs.pairs, paths), demands, filled: next.filled, replaced, returned: widerReturn(before.returned, next.returned) };
}

function widerReturn(before: Returned, next: Returned): Returned {
  if (before.kind !== "place" || next.kind !== "place") return next;
  return { ...next, path: mergePaths(before.path, next.path, true) ?? next.path };
}

export function sameSummary(a: Summary, b: Summary): boolean {
  return (
    sameLists(a.writes, b.writes, ({ path }) => hashPath(path), (x, y) => x.effect === y.effect && x.scalar === y.scalar && samePath(x.path, y.path)) &&
    sameLists(a.reads, b.reads, (path) => hashPath(path), samePath) &&
    sameLists(a.passed, b.passed, (path) => hashPath(path), samePath) &&
    sameLists(a.dups, b.dups, (dup) => hashPair(dup.a, dup.b), (x, y) => samePath(x.a, y.a) && samePath(x.b, y.b)) &&
    sameLists(a.demands, b.demands, ({ path }) => hashPath(path), (x, y) => samePath(x.path, y.path)) &&
    sameLists(a.filled, b.filled, (local) => local, (x, y) => x === y) &&
    sameLists(a.replaced, b.replaced, (path) => hashPath(path), samePath) &&
    sameReturned(a.returned, b.returned)
  );
}

/** The lists have the same entries in some order. `hash` gives the same number for the same entries. */
function sameLists<T>(a: readonly T[], b: readonly T[], hash: (entry: T) => number, same: (x: T, y: T) => boolean): boolean {
  if (a.length !== b.length) return false;
  const byHash = Map.groupBy(b, hash);
  return a.every((x) => byHash.get(hash(x))?.some((y) => same(x, y)) === true);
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
