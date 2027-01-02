// Names of a function that can lead to one array of the caller.
//
// A call is accepted when no path the callee writes through one of its names meets a path
// it uses through another one (`recordOverlaps`). The two names can still share an array:
// one writes `.n` of an element, and the other runs over all elements and reads `.m`. A
// loop that holds whole elements is not valid then, so the lowering asks here. The answer is
// the sum over all calls of the function; "can share" is always safe.

import type { Path, Root } from "./alias-paths.ts";
import { isStrict, relate } from "./alias-paths.ts";

/** What one call says about two names of its callee. */
export interface SharedNames {
  readonly names: readonly [Root, Root];
  /** Null: the call itself shows that they share an array. Otherwise they do when these two names of the caller do. */
  readonly when: readonly [Root, Root] | null;
}

/** The names `written` and `used` of a callee, which are these places of the caller. */
export function sharedNames(written: Root, writtenAt: Path, used: Root, usedAt: Path): SharedNames | null {
  const names = [nameOf(written), nameOf(used)] as const;
  if (writtenAt.root === usedAt.root) return hasArrayAround(usedAt, writtenAt) ? { names, when: null } : null;
  return { names, when: [nameOf(writtenAt.root), nameOf(usedAt.root)] };
}

/** Whether an array on the way to `used` can have `written` inside it. */
function hasArrayAround(used: Path, written: Path): boolean {
  if (used.deep && relate(used, written) !== null) return true;
  return used.steps.some((step, i) => {
    if (step.kind !== "elem" && step.kind !== "length") return false;
    const above = relate({ root: used.root, steps: used.steps.slice(0, i), deep: false }, written)?.above ?? null;
    return above !== null && isStrict(above);
  });
}

/** A name, whether the path starts at what it holds now or held at the entry. */
function nameOf(root: Root): Root {
  return root.kind === "old" ? nameOf(root.of) : root;
}

/** The pairs of names that can share an array, with those that follow from a pair of the caller. */
export class Sharing {
  private readonly pairs = new Map<Root, Set<Root>>();

  constructor(found: Iterable<SharedNames>) {
    // By the two names of the caller, in either order. The paths of one call give the same names many times.
    const implied = new Map<Root, Map<Root, PairSet>>();
    const pending: (readonly [Root, Root])[] = [];
    for (const { names, when } of found) {
      if (when === null) pending.push(names);
      else for (const [a, b] of [when, [when[1], when[0]]] as const) entryOf(entryOf(implied, a, () => new Map<Root, PairSet>()), b, () => new PairSet()).add(names);
    }
    for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
      const [a, b] = pair;
      if (this.has(a, b)) continue;
      this.add(a, b);
      this.add(b, a);
      pending.push(...(implied.get(a)?.get(b)?.list ?? []));
    }
  }

  private add(a: Root, b: Root): void {
    const others = this.pairs.get(a);
    if (others === undefined) this.pairs.set(a, new Set([b]));
    else others.add(b);
  }

  has(a: Root, b: Root): boolean {
    return this.pairs.get(a)?.has(b) ?? false;
  }
}

/** Pairs of names without repeats. */
class PairSet {
  readonly list: (readonly [Root, Root])[] = [];
  private readonly seconds = new Map<Root, Set<Root>>();

  add(names: readonly [Root, Root]): void {
    const [first, second] = names;
    const seconds = entryOf(this.seconds, first, () => new Set<Root>());
    if (seconds.has(second)) return;
    seconds.add(second);
    this.list.push(names);
  }
}

function entryOf<K, V>(table: Map<K, V>, key: K, make: () => V): V {
  const known = table.get(key);
  if (known !== undefined) return known;
  const made = make();
  table.set(key, made);
  return made;
}
