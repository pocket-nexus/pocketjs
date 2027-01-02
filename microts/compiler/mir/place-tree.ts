/**
 * Items by place. The places that start with the same steps share a path from the root, so
 * the places that may share storage with a given one are found without a look at the others.
 */

import { unreachable } from "../support/assert.ts";
import type { CapId, MirLocalId, StaticId } from "../support/ids.ts";
import { localOf, stepsAlike } from "./dataflow-places.ts";
import type { Place, Projection } from "./nodes.ts";
import { compareSteps, storagePath } from "./place.ts";

interface Node<T> {
  readonly items: T[];
  /** The children for an element at the position a local holds: there can be one for each local of the function. */
  readonly positions: Map<MirLocalId, Child<T>>;
  readonly others: Child<T>[];
}

interface Child<T> {
  readonly step: Projection;
  readonly node: Node<T>;
}

export class PlaceTree<T> {
  private readonly locals = new Map<MirLocalId, Node<T>>();
  private readonly statics = new Map<StaticId, Node<T>>();
  private readonly caps = new Map<CapId, Node<T>>();
  /** Places with a `cell` as their base: each may be in any capability. */
  private readonly cells = node<T>();

  add(place: Place, item: T): void {
    let at = this.root(place) ?? this.plant(place);
    for (const step of storagePath(place)) {
      let child = childFor(at, step);
      if (child === undefined) {
        child = { step, node: node() };
        const position = positionOf(step);
        if (position === null) at.others.push(child);
        else at.positions.set(position, child);
      }
      at = child.node;
    }
    at.items.push(item);
  }

  /** The items of the places that are written like this one: see `writtenAlike`. */
  at(place: Place): readonly T[] {
    let at = this.root(place);
    for (const step of storagePath(place)) at = at === undefined ? undefined : childFor(at, step)?.node;
    return at?.items ?? [];
  }

  /** The items of the places that are written like this one, or like a part of it. */
  within(place: Place): readonly T[] {
    let at = this.root(place);
    for (const step of storagePath(place)) at = at === undefined ? undefined : childFor(at, step)?.node;
    const found: T[] = [];
    if (at !== undefined) collect(at, found);
    return found;
  }

  /** An item has a place that this one is a part of, or that is written like it. */
  around(place: Place): boolean {
    let at = this.root(place);
    if (at !== undefined && at.items.length > 0) return true;
    for (const step of storagePath(place)) {
      at = at === undefined ? undefined : childFor(at, step)?.node;
      if (at !== undefined && at.items.length > 0) return true;
    }
    return false;
  }

  /** The items of the places that may share storage with this one: see `placesOverlap`. In no particular order. */
  overlapping(place: Place): readonly T[] {
    const found: T[] = [];
    const path = storagePath(place);
    for (const root of this.rootsNear(place)) {
      const visit = (at: Node<T>, depth: number): void => {
        const step = path[depth];
        if (step === undefined) return collect(at, found);
        for (const item of at.items) found.push(item);
        for (const child of [...at.positions.values(), ...at.others]) {
          const order = compareSteps(child.step, step);
          if (order === "may-equal") visit(child.node, depth + 1);
          else if (order === "unrelated") collect(child.node, found);
        }
      };
      visit(root, 0);
    }
    return found;
  }

  /** The items of the places that start at the local. */
  below(local: MirLocalId): readonly T[] {
    const found: T[] = [];
    const root = this.locals.get(local);
    if (root !== undefined) collect(root, found);
    return found;
  }

  private root({ base }: Place): Node<T> | undefined {
    switch (base.kind) {
      case "local":
        return this.locals.get(base.local);
      case "static":
        return this.statics.get(base.static);
      case "cap":
        return this.caps.get(base.cap);
      case "cell":
        return this.cells;
      default:
        return unreachable(base, "place base");
    }
  }

  private plant({ base }: Place): Node<T> {
    const root = node<T>();
    switch (base.kind) {
      case "local":
        this.locals.set(base.local, root);
        return root;
      case "static":
        this.statics.set(base.static, root);
        return root;
      case "cap":
        this.caps.set(base.cap, root);
        return root;
      case "cell":
        return this.cells;
      default:
        return unreachable(base, "place base");
    }
  }

  private rootsNear(place: Place): readonly Node<T>[] {
    const own = this.root(place);
    const { kind } = place.base;
    if (kind === "cell") return [this.cells, ...this.caps.values()];
    return [...(own === undefined ? [] : [own]), ...(kind === "cap" ? [this.cells] : [])];
  }
}

function node<T>(): Node<T> {
  return { items: [], positions: new Map(), others: [] };
}

function positionOf(step: Projection): MirLocalId | null {
  return step.kind === "index" ? localOf(step.index) : null;
}

function childFor<T>({ positions, others }: Node<T>, step: Projection): Child<T> | undefined {
  const position = positionOf(step);
  return position === null ? others.find((child) => stepsAlike(child.step, step)) : positions.get(position);
}

function collect<T>({ items, positions, others }: Node<T>, into: T[]): void {
  for (const item of items) into.push(item);
  for (const child of positions.values()) collect(child.node, into);
  for (const child of others) collect(child.node, into);
}
