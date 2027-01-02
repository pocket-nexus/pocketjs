// Pairs of slots that hold one object: how the state of `alias-state.ts` stores and compares
// them, and how it names the parts of a value that have other names.

import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { type Condition, mergeConditions, sameCondition } from "./alias-conditions.ts";
import type { Origin } from "./alias-ops.ts";
import { UNKNOWN } from "./alias-index.ts";
import { hashPath, mapIndices, mergePaths, type Path, PathPairs, type PathSpace, relate, type Root, samePath, sameSkeleton, standsFor, type Tail, upTo } from "./alias-paths.ts";

/** Where and how the second name of an object was made. */
export interface Cause {
  readonly span: Span;
  readonly origin: Origin;
  /** The local whose initialisation made it, when the local was first tried as a binding alias. */
  readonly local: LocalId | null;
  /** One of the names has a type with fewer properties. */
  readonly width: boolean;
  /** The place in a callee that made it; `span` is then the call. */
  readonly inside: Span | null;
}

export interface Dup {
  readonly a: Path;
  readonly b: Path;
  readonly cause: Cause;
  readonly when: Condition | null;
}

/** A pair with a number that is the same for the same two paths, in either order. */
export interface StoredDup extends Dup {
  readonly hash: number;
  /** `limited` has nothing more to give up in it. */
  readonly isLimited: boolean;
}

export function store({ a, b, cause, when }: Dup, isLimited = false): StoredDup {
  return { a, b, cause, when, hash: hashPair(a, b), isLimited };
}

export function hashPair(a: Path, b: Path): number {
  return (hashPath(a) + hashPath(b)) | 0;
}

/**
 * From this number of pairs on, the positions in them are forgotten, and where as many are
 * left their paths pass two objects of types that contain each other and not three. A pair of
 * any two elements, or of two deep paths, stands for each of the pairs it replaces. What is lost
 * is which elements, and which objects below the second one, are the same.
 */
export const MANY = 256;

/** The same list when nothing has to be given up. */
export function limited(pairs: readonly Dup[], paths: PathSpace): readonly Dup[] {
  if (pairs.length <= MANY) return pairs;
  const anywhere = replaced(pairs, withoutPositions);
  return anywhere.length <= MANY ? anywhere : replaced(anywhere, (path) => paths.shortened(path));
}

/** What `limited` makes of a pair when many are left without their positions. */
export function shortest({ a, b, cause }: Dup, paths: PathSpace): Dup {
  return { a: paths.shortened(withoutPositions(a)), b: paths.shortened(withoutPositions(b)), cause, when: null };
}

function withoutPositions(path: Path): Path {
  return mapIndices(path, (index) => (index.length === 0 ? index : UNKNOWN));
}

function replaced(pairs: readonly Dup[], by: (path: Path) => Path): readonly Dup[] {
  const next = pairs.map((pair) => ({ pair, a: by(pair.a), b: by(pair.b) }));
  if (next.every(({ pair, a, b }) => pair.a === a && pair.b === b)) return pairs;
  const found = new PathPairs();
  return next.flatMap(({ pair: { cause }, a, b }) => ((hashPath(a) < hashPath(b) ? found.add(a, b) : found.add(b, a)) ? [{ a, b, cause, when: null }] : []));
}

/** From this number of pairs on, a pair is looked up by its hash. */
export const INDEXED = 16;

/** The positions of the pairs of one list, by hash. A list that is changed other than at its end has a new index. */
export class PairIndex {
  private readonly positions = new Map<number, number[]>();

  constructor(readonly pairs: readonly StoredDup[]) {
    pairs.forEach(({ hash }, i) => this.add(hash, i));
  }

  add(hash: number, position: number): void {
    const known = this.positions.get(hash);
    if (known === undefined) this.positions.set(hash, [position]);
    else known.push(position);
  }

  at(hash: number): readonly number[] {
    return this.positions.get(hash) ?? [];
  }
}

/**
 * The positions of the pairs of one list by their two roots, in either order. Only pairs with
 * the same two roots can stand for each other or become one.
 */
export class PairsByRoots {
  private readonly positions = new Map<Root, Map<Root, number[]>>();

  constructor(pairs: readonly Dup[] = []) {
    pairs.forEach((pair, i) => this.add(pair, i));
  }

  add(pair: Dup, position: number): void {
    const [first, second] = rootsOf(pair);
    const seconds = this.positions.get(first) ?? new Map<Root, number[]>();
    this.positions.set(first, seconds);
    const own = seconds.get(second);
    if (own === undefined) seconds.set(second, [position]);
    else own.push(position);
  }

  at(pair: Dup): readonly number[] {
    const [first, second] = rootsOf(pair);
    return this.positions.get(first)?.get(second) ?? [];
  }
}

function rootsOf({ a, b }: Dup): readonly [Root, Root] {
  return a.root.id <= b.root.id ? [a.root, b.root] : [b.root, a.root];
}

/** Another name for something at or below a path. */
export interface Share {
  /** From the path to the shared slot. */
  readonly at: Tail;
  readonly other: Path;
  /** Where `other` is a part of the same value: how a copy of the value has the two slots. */
  readonly inner: Inner | null;
  readonly cause: Cause;
  readonly when: Condition | null;
}

interface Inner {
  /** From the path to `other`. */
  readonly to: Tail;
  /**
   * The two slots are in different elements of an array, and the path names one element of
   * it. A copy of one element does not have both; a copy of every element does.
   */
  readonly isApart: boolean;
}

/** `slot` and `other` are two names of one object, and `slot` is at or below `path`. */
export function innerOf(path: Path, slot: Path, other: Path): Inner | null {
  const to = relate(path, other)?.above ?? null;
  const length = path.steps.length;
  return to === null ? null : { to, isApart: relate(upTo(slot, length), upTo(other, length)) === null };
}

/** The pairs have the same two paths, in either order. */
export function isSamePair(a: Dup, b: Dup, same: (a: Path, b: Path) => boolean): boolean {
  return (same(a.a, b.a) && same(a.b, b.b)) || (same(a.a, b.b) && same(a.b, b.a));
}

/**
 * The first pair says everything that the second one says. A state or summary that grows until
 * it is stable takes no such pair: it can be one that the limit on their number has replaced.
 */
export function impliesPair(own: Dup, other: Dup): boolean {
  if (own.when !== null && !sameCondition(own.when, other.when)) return false;
  return (standsFor(own.a, other.a) && standsFor(own.b, other.b)) || (standsFor(own.a, other.b) && standsFor(own.b, other.a));
}

export function isImplied(own: Dup | undefined, other: Dup): boolean {
  return own !== undefined && impliesPair(own, other);
}

/** One pair for both, which differ in positions only. The first one when it stands for the second. */
export function widenedPair(own: Dup, other: Dup): Dup {
  const [left, right] = sameSkeleton(own.a, other.a) && sameSkeleton(own.b, other.b) ? [other.a, other.b] : [other.b, other.a];
  const a = mergePaths(own.a, left, true) ?? own.a;
  const b = mergePaths(own.b, right, true) ?? own.b;
  const when = mergeConditions(own.when, other.when, true);
  return samePath(a, own.a) && samePath(b, own.b) && sameCondition(when, own.when) ? own : { a, b, cause: own.cause, when };
}

/**
 * A list of pairs that a loop goes on to extend: pairs that differ in positions only become
 * one, whose bounds go to infinity when they move, so that the list stops growing.
 */
export class WidenedPairs {
  private readonly list: Dup[] = [];
  /** By a number that is the same for the pairs that become one, in either order. */
  private readonly places = new Map<number, number[]>();
  private readonly byRoots = new PairsByRoots();

  constructor(pairs: readonly Dup[] = []) {
    for (const pair of pairs) this.add(pair);
  }

  get pairs(): readonly Dup[] {
    return this.list;
  }

  /** Whether the list says more than before. */
  add(dup: Dup): boolean {
    if (this.byRoots.at(dup).some((i) => isImplied(this.list[i], dup))) return false;
    const hash = (hashPath(dup.a, false) + hashPath(dup.b, false)) | 0;
    const places = this.places.get(hash) ?? [];
    for (const at of places) {
      const own = this.list[at];
      if (own === undefined || !isSamePair(own, dup, sameSkeleton)) continue;
      const next = widenedPair(own, dup);
      this.list[at] = next;
      return next !== own;
    }
    const added = this.list.push(dup) - 1;
    this.places.set(hash, [...places, added]);
    this.byRoots.add(dup, added);
    return true;
  }
}
