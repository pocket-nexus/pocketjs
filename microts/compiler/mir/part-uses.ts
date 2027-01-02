/**
 * Whether what functions do to their parameters reaches a place. A function that lends a
 * part of its parameter on does there what its callee does, so a recursive function
 * reaches parts at any depth. Their paths are not listed: a question is about one place,
 * and the search follows the calls along the steps of that place. It visits a parameter at
 * most once for each number of steps behind it.
 */

import type { FnId } from "../support/ids.ts";
import type { Place, Projection } from "./nodes.ts";
import { basesOverlap, compareSteps, placesOverlap, storagePath } from "./place.ts";

/** A place a function lends to another one. */
export interface PassedOn {
  readonly place: Place;
  readonly callee: FnId;
  readonly param: number;
}

/** Places something happens to, and places that are lent, where it happens to the parts the callee does it to. */
export interface PlaceUses {
  readonly places: readonly Place[];
  readonly passed: readonly PassedOn[];
}

interface Visit {
  readonly fn: FnId;
  readonly param: number;
  /** How many steps of the place lead to the parameter. All of them: the parameter is the place, or is inside it. */
  readonly steps: number;
}

export class PartUses {
  /**
   * `usesOf`: what the function does, in terms of the parameter; null when it is not known,
   * and the whole argument counts. `count` receives the work of each visit.
   */
  constructor(
    private readonly usesOf: (fn: FnId, param: number) => PlaceUses | null,
    private readonly count: (work: number) => void,
  ) {}

  /** One of the places that are used may share storage with this one: see `placesOverlap`. */
  meets({ places, passed }: PlaceUses, place: Place): boolean {
    if (places.some((used) => placesOverlap(used, place))) return true;
    const path = storagePath(place);
    const seen = new Map<FnId, Set<number>>();
    const open: Visit[] = [];
    const enter = ({ callee, param }: PassedOn, proj: readonly Projection[], from: number): void => {
      const steps = follow(path, from, proj);
      if (steps === null) return;
      const key = param * (path.length + 1) + steps;
      const known = seen.get(callee);
      if (known?.has(key) === true) return;
      if (known === undefined) seen.set(callee, new Set([key]));
      else known.add(key);
      open.push({ fn: callee, param, steps });
    };
    for (const lent of passed) if (basesOverlap(lent.place.base, place.base)) enter(lent, storagePath(lent.place), 0);
    // The iteration reaches the visits that are added while it runs.
    for (const { fn, param, steps } of open) {
      const uses = this.usesOf(fn, param);
      this.count(1 + (uses === null ? 0 : uses.places.length + uses.passed.length));
      if (uses === null || uses.places.some(({ proj }) => follow(path, steps, proj) !== null)) return true;
      for (const lent of uses.passed) enter(lent, lent.place.proj, steps);
    }
    return false;
  }
}

/** How many steps of the path are behind after `proj`, which starts at the step `from`. Null when the two are apart. */
function follow(path: readonly Projection[], from: number, proj: readonly Projection[]): number | null {
  let at = from;
  for (const step of proj) {
    const next = path[at];
    if (next === undefined) return at;
    const order = compareSteps(step, next);
    if (order === "disjoint") return null;
    // Nothing tells apart what follows.
    if (order === "unrelated") return path.length;
    at++;
  }
  return at;
}
