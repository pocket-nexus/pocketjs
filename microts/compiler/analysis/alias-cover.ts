// The lists of paths in the summary of a function: what it reads, passes on and writes.
//
// A caller asks one question about such a path: can it meet another one. A path that stands
// for everything that another path of the list stands for answers for both, so the other one
// is left out. A deep path and every path below it would be entries of their own otherwise,
// and their number would grow with the third power of the number of types that contain each
// other.

import { mergePaths, type Path, type PathSpace, sameSkeleton, standsFor, type Step } from "./alias-paths.ts";

/**
 * From this number of entries on, the paths of a list pass two objects of types that contain
 * each other and not three. A caller of a function that uses so many places of a recursive
 * structure sees all of them below the second object as one place. What is lost is that the
 * function leaves one of them alone.
 */
export const MANY_ENTRIES = 128;

interface Entry {
  readonly path: Path;
}

/**
 * One entry for paths that differ in positions only, and none for what another one stands for.
 * `reads`: a path stands for what is below it. A write replaces the slot of its path and leaves
 * what is below it as it is, unless the path is deep.
 */
export function withoutCovered<T extends Entry>(entries: readonly T[], paths: PathSpace, kind: "reads" | "writes"): readonly T[] {
  const all = uncovered(entries, kind);
  return all.length < MANY_ENTRIES ? all : uncovered(all.map((entry) => ({ ...entry, path: paths.shortened(entry.path) })), kind);
}

/** In the order of `entries`. */
function uncovered<T extends Entry>(entries: readonly T[], kind: "reads" | "writes"): readonly T[] {
  const cover = new Cover<T>(kind);
  const order = entries.map((entry, position) => ({ entry, position }));
  // What stands for a path is not longer than the path, and is deep where it has its length.
  for (const { entry, position } of order.sort((a, b) => rank(a.entry.path) - rank(b.entry.path))) cover.add(entry, position);
  return cover.kept.sort((a, b) => a.position - b.position).map(({ entry }) => entry);
}

function rank({ steps, deep }: Path): number {
  return steps.length * 2 + (deep ? 0 : 1);
}

class Cover<T extends Entry> {
  readonly kept: { entry: T; readonly position: number }[] = [];
  /** By a number that is the same for paths that differ in positions only. */
  private readonly places = new Map<number, { entry: T; readonly position: number }[]>();

  constructor(private readonly kind: "reads" | "writes") {}

  add(entry: T, position: number): void {
    const { path } = entry;
    let key = path.root.id;
    for (let length = 0; ; length++) {
      if (this.at(key).some((own) => own.entry.path.steps.length === length && this.covers(own.entry.path, path))) return;
      const step = path.steps[length];
      if (step === undefined) break;
      key = withStep(key, step);
    }
    const same = this.at(key);
    for (const own of same) {
      if (!sameSkeleton(own.entry.path, path)) continue;
      own.entry = { ...own.entry, path: mergePaths(own.entry.path, path, true) ?? own.entry.path };
      return;
    }
    const added = { entry, position };
    this.kept.push(added);
    this.places.set(key, [...same, added]);
  }

  private covers(own: Path, path: Path): boolean {
    return standsFor(this.kind === "reads" ? { ...own, deep: true } : own, path);
  }

  private at(key: number): readonly { entry: T; readonly position: number }[] {
    return this.places.get(key) ?? [];
  }
}

function withStep(key: number, step: Step): number {
  const name = step.kind === "field" ? step.name : "";
  const detail = step.kind === "tupleField" ? step.index : step.kind === "capture" ? step.local : name.length;
  let hash = (Math.imul(key, 31) + step.kind.length * 64 + detail) | 0;
  for (let i = 0; i < name.length; i++) hash = (Math.imul(hash, 31) + name.charCodeAt(i)) | 0;
  return hash;
}
