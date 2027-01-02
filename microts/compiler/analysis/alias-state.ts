// What the alias analysis knows at one point of a function.
//
// The main part is the set of duplicates: pairs of slots that hold one object of the
// source. In the output each of the two slots has a value of its own, and the values are
// equal as long as nothing is written below either slot. A pair says so for the slots and
// for everything below them, and "may" is enough: a pair that does not hold in some
// execution costs precision and nothing else.

import type { LocalId } from "../support/ids.ts";
import type { PlaceStep } from "./alias-facts.ts";
import { changedCondition, type Condition, conditionOf, containsWhen, isRemoved, mapCondition, mergeConditions, sameCondition } from "./alias-conditions.ts";
import type { Change } from "./alias-edits.ts";
import { afterAssignment, bounded, hull, type Index, isExact, ORIGIN, sameTerms, term, UNKNOWN, widened, withTerm } from "./alias-index.ts";
import { appendedPath, changedPath } from "./alias-moves.ts";
import type { Bound } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { contains, isExactPath, isSameSlot, mapIndices, type Path, relate, type Root, samePath, sameSkeleton, type Tail } from "./alias-paths.ts";
import { type Cause, type Dup, hashPair, INDEXED, innerOf, isImplied, isSamePair, limited, MANY, PairIndex, PairsByShape, type Share, shortest, store, type StoredDup, widenedPair } from "./alias-pairs.ts";
import { SlotNumbers } from "./alias-slot-numbers.ts";
import { joinAlias, missingIn, samePaths, sameTables, withoutRepeats } from "./alias-state-parts.ts";

/** A name that holds no value: the place it stands for. */
export interface Alias {
  readonly path: Path;
  /** The steps of the place as the facts name them; null when it has no such form. */
  readonly steps: readonly PlaceStep[] | null;
  /** The name has an option type and the steps lead to the payload: a step "some" on it stays there. */
  readonly lifted: boolean;
  /** The local aliases the place goes through. */
  readonly chain: readonly LocalId[];
}

/** `local = array.length + offset`. */
interface Length {
  readonly array: Path;
  readonly offset: number;
}

/** A slot an operation still needs after it has changed the state, with the condition of the pair it comes from. */
export interface Followed {
  readonly path: Path;
  readonly when: Condition | null;
}

/**
 * Whose change moves a followed slot. "before": the slot was found before the operation, so
 * every change moves it. "after": its positions are those after the changes of arrays, and only
 * an assignment of an integer variable rewrites it.
 */
export type Found = "before" | "after";

/** What a change of the state does to the paths in it. */
interface Rewrite {
  /** The operation adds, removes or moves elements. */
  readonly isMove: boolean;
  /** The one root whose paths it changes; null when it changes the positions in any. */
  readonly root: Root | null;
  /** Null for a slot that is gone. */
  path(path: Path, when: Condition | null): Path | null;
  condition(when: Condition): Condition | null;
}

const HERE: Tail = { steps: [], deep: false };
/**
 * The number of replaced slots a state knows. A slot that is left out counts as one that can
 * still have the value of the entry, which is a further name and costs precision alone.
 */
const MOST_REPLACED = 32;

export class State {
  private pairs: StoredDup[] = [];
  /** Of the list `pairs` was when it was made; out of date when it is another list now. */
  private index: PairIndex | null = null;
  /** Every root of a pair, and some that were one. Most operations concern a root that is not among them. */
  private roots = new Set<Root>();
  aliases = new Map<LocalId, Alias>();
  /** What is known of integer variables, relative to constants and to each other. */
  ints = new Map<LocalId, Index>();
  lengths = new Map<LocalId, Length>();
  /** What is known of integers in slots, relative to constants and to integer variables. */
  private numbers = new SlotNumbers();
  /** The positions variables got an element from. The array can have changed since. */
  private elements = new Map<LocalId, Index>();
  /** Slots of the caller that have another value than at the entry, on every path. */
  replaced: Path[] = [];
  /** Arrays of the caller whose elements can have another position than at the entry. */
  moved: Path[] = [];
  /** The arrays, held in temporaries, whose comparator runs. */
  sorting: LocalId[] = [];
  private followed: { readonly found: Found; slots: (Followed | null)[] }[] = [];

  constructor(private readonly paths: PathSpace) {}

  clone(): State {
    const out = new State(this.paths);
    out.pairs = [...this.pairs];
    out.roots = new Set(this.roots);
    out.aliases = new Map(this.aliases);
    out.ints = new Map(this.ints);
    out.lengths = new Map(this.lengths);
    out.numbers = this.numbers.clone();
    out.elements = new Map(this.elements);
    out.replaced = [...this.replaced];
    out.moved = [...this.moved];
    out.sorting = [...this.sorting];
    return out;
  }

  // Duplicates

  get dups(): readonly Dup[] {
    return this.pairs;
  }

  set dups(dups: readonly Dup[]) {
    this.pairs = [];
    this.roots = new Set();
    this.index = null;
    for (const dup of dups) this.append(store(dup));
  }

  private filterDups(keep: (dup: Dup) => boolean): void {
    // A list that stays as it is keeps its index.
    if (!this.pairs.every(keep)) this.pairs = this.pairs.filter(keep);
  }

  /** The other names of what is at and below the path. */
  shares(path: Path): Share[] {
    const out: Share[] = [];
    if (!this.roots.has(path.root)) return out;
    for (const dup of this.pairs) {
      this.addShare(out, path, dup.a, dup.b, dup);
      this.addShare(out, path, dup.b, dup.a, dup);
    }
    return out;
  }

  private addShare(out: Share[], path: Path, slot: Path, other: Path, { cause, when: known }: Dup): void {
    const relation = relate(slot, path);
    if (relation === null) return;
    const when = known ?? (relation.must ? null : conditionOf(slot, path));
    if (relation.above !== null) {
      const below = this.paths.extend(other, relation.above);
      if (this.paths.exists(below)) out.push({ at: HERE, other: below, inner: innerOf(path, slot, below), cause, when });
    } else if (relation.below !== null) out.push({ at: relation.below, other, inner: innerOf(path, slot, other), cause, when });
  }

  /** Makes `target` a name for everything `shares` lists, which were the names of its new value. */
  addShares(target: Path, shares: readonly Share[], cause: (made: Cause) => Cause): void {
    for (const { at, other, cause: made, when } of shares) this.addDup(this.paths.extend(target, at), other, cause(made), when);
  }

  /**
   * `target` has got a copy of a value, and `shares` are the other names of what is in the
   * value. Two parts of the value that are one object are one object in the copy too. That
   * pair does not follow from those of `addShares`, which name the value the copy was made
   * of: they end with it.
   */
  addInner(target: Path, shares: readonly Share[], cause: (made: Cause) => Cause): void {
    for (const { at, inner, cause: made, when } of shares) {
      if (inner === null || (inner.isApart && isExactPath(target))) continue;
      this.addDup(this.paths.extend(target, at), this.paths.extend(target, inner.to), cause(made), when);
    }
  }

  addDup(a: Path, b: Path, cause: Cause, when: Condition | null = null): void {
    if (isSameSlot(a, b) || !this.paths.exists(a) || !this.paths.exists(b) || (a.root.kind === "old" && b.root.kind === "old")) return;
    if (when !== null && a.steps.length === b.steps.length && !b.deep && containsWhen(a, b, when)) return;
    this.insert(store({ a, b, cause, when }));
  }

  /** A pair of another state stays the same object: two states have most of their pairs in common, and these are compared first. */
  private insert(pair: StoredDup): void {
    const { a, b, hash, when } = pair;
    const at = this.positionOf(a, b, hash);
    const own = this.pairs[at];
    if (own === undefined) this.append(pair);
    else if (own.when !== null && !sameCondition(own.when, when)) this.pairs[at] = { ...own, when: mergeConditions(own.when, when, false) };
  }

  private append(pair: StoredDup): void {
    if (this.index?.pairs === this.pairs) this.index.add(pair.hash, this.pairs.length);
    this.pairs.push(pair);
    this.roots.add(pair.a.root);
    this.roots.add(pair.b.root);
  }

  /** -1: there is no such pair. */
  private positionOf(a: Path, b: Path, hash: number): number {
    const { pairs } = this;
    const isSame = (dup: StoredDup | undefined): boolean => dup !== undefined && dup.hash === hash && ((samePath(dup.a, a) && samePath(dup.b, b)) || (samePath(dup.a, b) && samePath(dup.b, a)));
    if (pairs.length < INDEXED) return pairs.findIndex(isSame);
    if (this.index?.pairs !== pairs) this.index = new PairIndex(pairs);
    return this.index.at(hash).find((at) => isSame(pairs[at])) ?? -1;
  }

  // Changes of storage

  private rewrite({ isMove, root, path: map, condition }: Rewrite): void {
    const pairs: StoredDup[] = [];
    let isChanged = false;
    for (const dup of this.pairs) {
      // A limited pair has no positions.
      if (dup.when === null && (root === null ? dup.isLimited : dup.a.root !== root && dup.b.root !== root)) {
        pairs.push(dup);
        continue;
      }
      const a = map(dup.a, dup.when);
      const b = a === null ? null : map(dup.b, dup.when);
      const when = dup.when === null ? null : condition(dup.when);
      const isSame = a === dup.a && b === dup.b && when === dup.when;
      isChanged ||= !isSame;
      if (isSame) pairs.push(dup);
      else if (a !== null && b !== null && !isSameSlot(a, b)) pairs.push(store({ ...dup, a, b, when }));
    }
    // A list that stays as it is keeps its index.
    if (isChanged) this.pairs = pairs;
    for (const [local, alias] of this.aliases) {
      // An alias of an element that is gone stays: a use of it is what refutes the alias.
      const path = map(alias.path, null) ?? alias.path;
      if (path !== alias.path) this.aliases.set(local, { ...alias, path });
    }
    for (const [local, length] of this.lengths) {
      const array = map(length.array, null);
      if (array === null) this.lengths.delete(local);
      else if (array !== length.array) this.lengths.set(local, { ...length, array });
    }
    this.numbers.move((path) => map(path, null));
    const replaced = this.replaced.flatMap((path) => map(path, null) ?? []);
    if (replaced.length !== this.replaced.length || replaced.some((path, i) => path !== this.replaced[i])) this.replaced = withoutRepeats(replaced);
    for (const group of this.followed) {
      if (isMove && group.found === "after") continue;
      group.slots = group.slots.map((slot) => {
        const path = slot === null ? null : map(slot.path, slot.when);
        return slot === null || path === null ? null : { path, when: slot.when === null ? null : condition(slot.when) };
      });
    }
  }

  /**
   * Runs an operation that changes the state, and gives the slots as they are afterwards. A
   * slot that an operation finds before it adds, removes or moves elements, or assigns an
   * integer variable, has other positions after that; null stands for one that is gone.
   */
  follow(slots: readonly Followed[], found: Found, operation: () => void): readonly (Followed | null)[] {
    const group: { readonly found: Found; slots: (Followed | null)[] } = { found, slots: [...slots] };
    this.followed.push(group);
    operation();
    this.followed = this.followed.filter((other) => other !== group);
    return group.slots;
  }

  /** The slot gets another value. `outer`: it is a slot of the caller. */
  replace(slot: Path, outer: boolean): void {
    this.forgetNumbers(slot);
    if (!isExactPath(slot)) return;
    const { root } = slot;
    if (this.roots.has(root)) this.filterDups(({ a, b, when }) => (a.root !== root && b.root !== root) || (!contains(slot, a) && !contains(slot, b) && (when === null || (!containsWhen(slot, a, when) && !containsWhen(slot, b, when)))));
    if (!outer || this.isReplaced(slot)) return;
    this.replaced = [...this.replaced.filter((path) => !contains(slot, path)).slice(1 - MOST_REPLACED), slot];
  }

  /** The arrays at and below the slot are others now, and so are the integers. */
  forgetNumbers(slot: Path): void {
    this.numbers.forget(slot);
    for (const [local, { array }] of this.lengths) if ((relate(slot, array)?.above ?? null) !== null) this.lengths.delete(local);
  }

  isReplaced(path: Path): boolean {
    return this.replaced.some((slot) => contains(slot, path));
  }

  /** Forgets the pairs of a temporary whose value is used in another way. */
  forget(temporary: Root): void {
    this.filterDups(({ a, b }) => a.root !== temporary && b.root !== temporary);
  }

  /** Forgets every pair, alias and number whose names are not used any more. */
  prune(isUsed: (root: Root) => boolean, isLive: (local: LocalId) => boolean): void {
    for (const local of this.aliases.keys()) if (!isLive(local)) this.aliases.delete(local);
    for (const local of this.ints.keys()) if (!isLive(local)) this.ints.delete(local);
    for (const local of this.lengths.keys()) if (!isLive(local)) this.lengths.delete(local);
    for (const local of this.elements.keys()) if (!isLive(local)) this.elements.delete(local);
    const named = new Set([...this.aliases.values()].map(({ path }) => path.root));
    this.numbers.prune((root) => isUsed(root) || named.has(root));
    const unused = new Set([...this.roots].filter((root) => !isUsed(root) && !named.has(root)));
    if (unused.size === 0) return;
    this.filterDups(({ a, b }) => !unused.has(a.root) && !unused.has(b.root));
    for (const root of unused) this.roots.delete(root);
  }

  /** The value of a temporary moves into a slot: the temporary is not used again. */
  rename(temporary: Root, slot: Path): void {
    const path = (from: Path): Path => (from.root === temporary ? this.paths.extend(slot, from) : from);
    if (this.roots.has(temporary)) this.roots.add(slot.root);
    this.rewrite({ isMove: false, root: temporary, path, condition: (when) => ({ ...when, array: path(when.array) }) });
  }

  change(array: Path, change: Change): void {
    this.rewrite({
      isMove: true,
      root: array.root,
      path: (path, when) => (when !== null && isRemoved(path, array, change, when) ? null : changedPath(path, array, change)),
      condition: (when) => changedCondition(when, array, change),
    });
    for (const [local, length] of this.lengths) {
      if (relate(array, length.array) === null) continue;
      if (change.kind === "append" && isSameSlot(array, length.array)) this.lengths.set(local, { ...length, offset: length.offset - 1 });
      else this.lengths.delete(local);
    }
    if (change.kind !== "append" && change.kind !== "grow" && !this.moved.some((path) => samePath(path, array))) this.moved = [...this.moved, array];
  }

  /**
   * After a write at `index`, which appends when it is the length. A position relative to
   * the end then means another element, so each pair with one is kept for both cases.
   */
  mayAppend(array: Path, index: Index): void {
    const dups = this.pairs;
    const grow: Change = { kind: "grow", most: 1 };
    this.pairs = [];
    this.change(array, grow);
    this.pairs = [...dups];
    for (const { a, b, cause, when } of dups) {
      if (samePath(changedPath(a, array, grow) ?? a, a) && samePath(changedPath(b, array, grow) ?? b, b)) continue;
      const left = appendedPath(a, array, index);
      const right = appendedPath(b, array, index);
      if (left !== null && right !== null) this.addDup(left, right, cause, when === null ? null : changedCondition(when, array, { kind: "append" }));
    }
  }

  // Integer variables

  setIndex(local: LocalId, value: Index, length: Length | null): void {
    const index = (at: Index): Index => (at.length === 0 ? at : afterAssignment(at, local, value));
    const path = (at: Path): Path => mapIndices(at, index);
    this.rewrite({
      isMove: false,
      root: null,
      path,
      condition: (when) => {
        const next = mapCondition(when, index);
        return next === null ? null : { ...next, array: path(when.array) };
      },
    });
    const own = this.ints.get(local) ?? UNKNOWN;
    for (const [other, known] of this.ints) if (other !== local) this.setInt(other, index(known));
    for (const [element, at] of this.elements) this.setElement(element, index(at));
    this.numbers.assign(index);
    const step = value.find((t) => t.base === local);
    this.setInt(local, step === undefined ? value : own.map(({ base, lo, hi }) => ({ base, lo: lo + step.lo, hi: hi + step.hi })));
    const before = this.lengths.get(local);
    if (length !== null) this.lengths.set(local, length);
    else if (step !== undefined && before !== undefined) this.lengths.set(local, { ...before, offset: before.offset + step.lo });
    else this.lengths.delete(local);
  }

  /**
   * The temporary, which nothing else assigns, gets the integer in the slot. It names the value
   * from here on where no constant and no other such temporary does.
   */
  snapshot(temporary: LocalId, slot: Path): void {
    this.setIndex(temporary, UNKNOWN, null);
    const value = this.numbers.at(slot);
    this.setInt(temporary, value);
    if (!value.some((t) => isExact(t) && (t.base === ORIGIN || this.paths.isTemporary(t.base as LocalId)))) this.numbers.set(slot, withTerm(value, temporary, term(temporary, 0)));
  }

  /** The slot has got the integer. */
  setNumber(slot: Path, value: Index): void {
    this.numbers.set(slot, value);
  }

  /** The path goes on only where the variable has such a value. */
  bound(local: LocalId, bound: Bound): void {
    this.setInt(local, bounded(this.ints.get(local) ?? UNKNOWN, bound));
  }

  setElement(local: LocalId, position: Index): void {
    if (position.length === 0) this.elements.delete(local);
    else this.elements.set(local, position);
  }

  /** The variable holds the element it got, so the position was not below 0. The terms give it relative to the variables of now. */
  hasElement(local: LocalId): void {
    for (const t of this.elements.get(local) ?? []) if (t.base >= 0 && isExact(t)) this.bound(t.base as LocalId, { kind: "least", value: -t.lo });
  }

  private setInt(local: LocalId, index: Index): void {
    if (index.length === 0) this.ints.delete(local);
    else this.ints.set(local, index);
  }

  // Joins

  /** Adds what holds in `other`. At a loop head `widen` bounds the positions. */
  join(other: State, widen: boolean): void {
    const added = missingIn(this.pairs, other.pairs);
    const groups = widen && added.length > 0 ? new PairsByShape(this.pairs) : null;
    for (const dup of added) this.joinDup(dup, groups);
    this.limitPairs();
    for (const [local, alias] of other.aliases) {
      const own = this.aliases.get(local);
      this.aliases.set(local, own === undefined ? alias : joinAlias(own, alias, widen));
    }
    for (const [local, index] of this.ints) {
      const next = other.ints.get(local);
      this.setInt(local, next === undefined ? UNKNOWN : (widen ? widened : hull)(index, next));
    }
    for (const [local, index] of this.elements) this.setElement(local, (widen ? widened : hull)(index, other.elements.get(local) ?? UNKNOWN));
    for (const [local, { array, offset }] of this.lengths) {
      const next = other.lengths.get(local);
      if (next === undefined || next.offset !== offset || !samePath(next.array, array)) this.lengths.delete(local);
    }
    this.numbers.join(other.numbers, widen);
    this.replaced = withoutRepeats([...this.replaced.filter((path) => other.isReplaced(path)), ...other.replaced.filter((path) => this.isReplaced(path))]);
    for (const array of other.moved) if (!this.moved.some((path) => samePath(path, array))) this.moved.push(array);
  }

  /** Gives up what tells pairs apart when there are many, of which more than `most` have it. */
  limitPairs(most = 0): void {
    if (this.pairs.length <= Math.max(MANY, most)) return;
    const added = this.pairs.filter(({ isLimited }) => !isLimited);
    if (added.length <= most) return;
    // Where the list was beyond the limit before, only what has been added since is replaced.
    if (added.length < this.pairs.length) {
      this.pairs = this.pairs.filter(({ isLimited }) => isLimited);
      for (const dup of added) {
        const { a, b, cause } = shortest(dup, this.paths);
        if (this.positionOf(a, b, hashPair(a, b)) < 0) this.append(store({ a, b, cause, when: null }, true));
      }
      return;
    }
    const fewer = limited(added, this.paths);
    this.pairs = fewer.map((dup) => store(dup, fewer.length > MANY));
  }

  /** `groups` are the pairs of this state; where there are some, positions that move become intervals. */
  private joinDup(dup: StoredDup, groups: PairsByShape | null): void {
    if (groups?.someAbove(dup, (i) => isImplied(this.pairs[i], dup)) === true) return;
    for (const at of groups?.same(dup) ?? []) {
      const own = this.pairs[at];
      if (own === undefined || !isSamePair(own, dup, sameSkeleton)) continue;
      const next = widenedPair(own, dup);
      if (next === own) return;
      this.pairs[at] = store(next);
      this.index = null;
      return;
    }
    const count = this.pairs.length;
    this.insert(dup);
    if (this.pairs.length > count) groups?.add(dup, count);
  }

  sameAs(other: State): boolean {
    return (
      this.pairs.length === other.pairs.length &&
      this.pairs.every((own, i) => {
        const { a, b, when, hash } = own;
        const dup = other.pairs[i];
        return dup === own || (dup?.hash === hash && samePath(a, dup.a) && samePath(b, dup.b) && sameCondition(when, dup.when));
      }) &&
      this.sameFacts(other)
    );
  }

  // Parts of a long list of pairs

  /** The state has so many pairs that it pays to run an operation with the new ones alone. */
  get isLong(): boolean {
    return this.pairs.length > MANY;
  }

  /** The pairs that `before` does not have; null when the state is not that one with more pairs. */
  addedTo(before: State): readonly StoredDup[] | null {
    const added = this.pairsWithout(before);
    return this.pairs.length - added.length === before.pairs.length && this.sameFacts(before) ? added : null;
  }

  /** Whether the state says everything that the other one says. */
  covers(other: State): boolean {
    return this.sameFacts(other) && other.pairsWithout(this).length === 0;
  }

  private pairsWithout(other: State): readonly StoredDup[] {
    return missingIn(other.pairs, this.pairs).filter((own) => {
      const dup = other.pairs[other.positionOf(own.a, own.b, own.hash)];
      return dup === undefined || !sameCondition(own.when, dup.when);
    });
  }

  /** The same state with these pairs alone. */
  withPairs(pairs: readonly StoredDup[]): State {
    const out = this.clone();
    out.pairs = [...pairs];
    return out;
  }

  addPairs(other: State): void {
    for (const dup of missingIn(this.pairs, other.pairs)) this.insert(dup);
    this.limitPairs();
  }

  /** The states know the same apart from the pairs. */
  private sameFacts(other: State): boolean {
    return (
      sameTables(this.aliases, other.aliases, (a, b) => samePath(a.path, b.path)) &&
      sameTables(this.ints, other.ints, sameTerms) &&
      sameTables(this.elements, other.elements, sameTerms) &&
      sameTables(this.lengths, other.lengths, (a, b) => a.offset === b.offset && samePath(a.array, b.array)) &&
      this.numbers.sameAs(other.numbers) &&
      samePaths(this.replaced, other.replaced) &&
      samePaths(this.moved, other.moved)
    );
  }
}
