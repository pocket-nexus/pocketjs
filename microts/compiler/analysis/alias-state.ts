// What the alias analysis knows at one point of a function.
//
// The main part is the set of duplicates: pairs of slots that hold one object of the
// source. In the output each of the two slots has a value of its own, and the values are
// equal as long as nothing is written below either slot. A pair says so for the slots and
// for everything below them, and "may" is enough: a pair that does not hold in some
// execution costs precision and nothing else.

import { bug } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { PlaceStep } from "./alias-facts.ts";
import { type Change, changedIndex } from "./alias-edits.ts";
import { afterAssignment, END, hull, type Index, mustEqual, sameTerms, shiftTerm, term, termOf, UNKNOWN, widened, withTerm } from "./alias-index.ts";
import type { Origin } from "./alias-ops.ts";
import { contains, hashPath, isExactPath, isSameSlot, mapIndices, mergePaths, type Path, type PathSpace, relate, type Root, samePath, sameSkeleton, type Step, type Tail } from "./alias-paths.ts";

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
interface StoredDup extends Dup {
  readonly hash: number;
}

function store(dup: Dup): StoredDup {
  return { ...dup, hash: (hashPath(dup.a) + hashPath(dup.b)) | 0 };
}

/**
 * The pair holds only when two positions are one. It was found by a comparison that says
 * "can be equal": with `held` a name of `xs[i]`, `xs[i] = xs[j]` makes `held` a name of the
 * new `xs[i]` only when `i` is `j`. A later pair of `xs[i]` and `xs[j]` under this condition
 * is a pair of one slot with itself.
 */
interface Condition {
  readonly left: Index;
  readonly right: Index;
}

/** Another name for something at or below a path. */
export interface Share {
  /** From the path to the shared slot. */
  readonly at: Tail;
  readonly other: Path;
  readonly cause: Cause;
  readonly when: Condition | null;
}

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

const HERE: Tail = { steps: [], deep: false };
/** From this number of pairs on, the positions in them are forgotten, so that pairs fall together. */
const MANY = 256;

export class State {
  private pairs: StoredDup[] = [];
  aliases = new Map<LocalId, Alias>();
  /** What is known of integer variables, relative to constants and to each other. */
  ints = new Map<LocalId, Index>();
  lengths = new Map<LocalId, Length>();
  /** Slots of the caller that have another value than at the entry, on every path. */
  replaced: Path[] = [];
  /** Arrays of the caller whose elements can have another position than at the entry. */
  moved: Path[] = [];
  /** The arrays, held in temporaries, whose comparator runs. */
  sorting: LocalId[] = [];

  constructor(private readonly paths: PathSpace) {}

  clone(): State {
    const out = new State(this.paths);
    out.pairs = [...this.pairs];
    out.aliases = new Map(this.aliases);
    out.ints = new Map(this.ints);
    out.lengths = new Map(this.lengths);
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
    this.pairs = dups.map(store);
  }

  filterDups(keep: (dup: Dup) => boolean): void {
    this.pairs = this.pairs.filter(keep);
  }

  /** The other names of what is at and below the path. */
  shares(path: Path): Share[] {
    const out: Share[] = [];
    for (const dup of this.dups) {
      this.addShare(out, path, dup.a, dup.b, dup);
      this.addShare(out, path, dup.b, dup.a, dup);
    }
    return out;
  }

  private addShare(out: Share[], path: Path, slot: Path, other: Path, { cause, when: known }: Dup): void {
    const relation = relate(slot, path);
    if (relation === null) return;
    const when = known ?? (relation.must ? null : conditionOf(slot, path));
    if (relation.above !== null) out.push({ at: HERE, other: this.paths.extend(other, relation.above), cause, when });
    else if (relation.below !== null) out.push({ at: relation.below, other, cause, when });
  }

  /** Makes `target` a name for everything `shares` lists, which were the names of its new value. */
  addShares(target: Path, shares: readonly Share[], cause: (made: Cause) => Cause): void {
    for (const { at, other, cause: made, when } of shares) this.addDup(this.paths.extend(target, at), other, cause(made), when);
  }

  addDup(a: Path, b: Path, cause: Cause, when: Condition | null = null): void {
    if (isSameSlot(a, b) || (a.root.kind === "old" && b.root.kind === "old")) return;
    if (when !== null && isSameSlotWhen(a, b, when)) return;
    const made = store({ a, b, cause, when });
    const at = this.pairs.findIndex((dup) => dup.hash === made.hash && ((samePath(dup.a, a) && samePath(dup.b, b)) || (samePath(dup.a, b) && samePath(dup.b, a))));
    const own = this.pairs[at];
    if (own === undefined) this.pairs.push(made);
    else if (own.when !== null && !sameCondition(own.when, when)) this.pairs[at] = { ...own, when: null };
  }

  // Changes of storage

  /** Applies `map` to every path; what it gives null for is gone. */
  mapPaths(map: (path: Path) => Path | null): void {
    this.pairs = this.pairs.flatMap((dup) => {
      const a = map(dup.a);
      const b = a === null ? null : map(dup.b);
      return a === null || b === null || isSameSlot(a, b) ? [] : a === dup.a && b === dup.b ? [dup] : [store({ ...dup, a, b })];
    });
    for (const [local, alias] of this.aliases) {
      // An alias of an element that is gone stays: a use of it is what refutes the alias.
      const path = map(alias.path) ?? alias.path;
      if (path !== alias.path) this.aliases.set(local, { ...alias, path });
    }
    for (const [local, length] of this.lengths) {
      const array = map(length.array);
      if (array === null) this.lengths.delete(local);
      else if (array !== length.array) this.lengths.set(local, { ...length, array });
    }
    this.replaced = withoutRepeats(this.replaced.flatMap((path) => map(path) ?? []));
  }

  /** The slot gets another value. `outer`: it is a slot of the caller. */
  replace(slot: Path, outer: boolean): void {
    this.forgetLengths(slot);
    if (!isExactPath(slot)) return;
    this.filterDups(({ a, b }) => !contains(slot, a) && !contains(slot, b));
    if (!outer || this.isReplaced(slot)) return;
    this.replaced = [...this.replaced.filter((path) => !contains(slot, path)), slot];
  }

  /** The arrays at and below the slot are others now. */
  forgetLengths(slot: Path): void {
    for (const [local, { array }] of this.lengths) if ((relate(slot, array)?.above ?? null) !== null) this.lengths.delete(local);
  }

  isReplaced(path: Path): boolean {
    return this.replaced.some((slot) => contains(slot, path));
  }

  /** Forgets every pair, alias and number whose names are not used any more. */
  prune(isUsed: (root: Root) => boolean, isLive: (local: LocalId) => boolean): void {
    for (const local of this.aliases.keys()) if (!isLive(local)) this.aliases.delete(local);
    for (const local of this.ints.keys()) if (!isLive(local)) this.ints.delete(local);
    for (const local of this.lengths.keys()) if (!isLive(local)) this.lengths.delete(local);
    if (this.pairs.length === 0) return;
    const named = new Set([...this.aliases.values()].map(({ path }) => path.root));
    this.filterDups(({ a, b }) => (isUsed(a.root) || named.has(a.root)) && (isUsed(b.root) || named.has(b.root)));
  }

  /** The value of a temporary moves into a slot: the temporary is not used again. */
  rename(temporary: Root, slot: Path): void {
    this.mapPaths((path) => (path.root === temporary ? this.paths.extend(slot, path) : path));
  }

  change(array: Path, change: Change): void {
    this.mapPaths((path) => changedPath(path, array, change));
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
      if (left !== null && right !== null) this.addDup(left, right, cause, when);
    }
  }

  // Integer variables

  setIndex(local: LocalId, value: Index, length: Length | null): void {
    this.mapPaths((path) => mapIndices(path, (index) => afterAssignment(index, local, value)));
    this.pairs = this.pairs.map((dup) => {
      if (dup.when === null) return dup;
      const left = afterAssignment(dup.when.left, local, value);
      const right = afterAssignment(dup.when.right, local, value);
      return { ...dup, when: left.length === 0 || right.length === 0 ? null : { left, right } };
    });
    const own = this.ints.get(local) ?? UNKNOWN;
    for (const [other, index] of this.ints) if (other !== local) this.setInt(other, afterAssignment(index, local, value));
    const step = value.find((t) => t.base === local);
    this.setInt(local, step === undefined ? value : own.map(({ base, lo, hi }) => ({ base, lo: lo + step.lo, hi: hi + step.hi })));
    const before = this.lengths.get(local);
    if (length !== null) this.lengths.set(local, length);
    else if (step !== undefined && before !== undefined) this.lengths.set(local, { ...before, offset: before.offset + step.lo });
    else this.lengths.delete(local);
  }

  private setInt(local: LocalId, index: Index): void {
    if (index.length === 0) this.ints.delete(local);
    else this.ints.set(local, index);
  }

  // Joins

  /** Adds what holds in `other`. At a loop head `widen` bounds the positions. */
  join(other: State, widen: boolean): void {
    for (const dup of other.dups) this.joinDup(dup, widen);
    if (this.pairs.length > MANY) {
      const all = this.pairs;
      this.pairs = [];
      for (const { a, b, cause } of all) this.addDup(forgetIndices(a), forgetIndices(b), cause);
    }
    for (const [local, alias] of other.aliases) {
      const own = this.aliases.get(local);
      this.aliases.set(local, own === undefined ? alias : joinAlias(own, alias, widen));
    }
    for (const [local, index] of this.ints) {
      const next = other.ints.get(local);
      this.setInt(local, next === undefined ? UNKNOWN : (widen ? widened : hull)(index, next));
    }
    for (const [local, { array, offset }] of this.lengths) {
      const next = other.lengths.get(local);
      if (next === undefined || next.offset !== offset || !samePath(next.array, array)) this.lengths.delete(local);
    }
    this.replaced = withoutRepeats([...this.replaced.filter((path) => other.isReplaced(path)), ...other.replaced.filter((path) => this.isReplaced(path))]);
    for (const array of other.moved) if (!this.moved.some((path) => samePath(path, array))) this.moved.push(array);
  }

  private joinDup(dup: Dup, widen: boolean): void {
    if (widen) {
      const at = this.pairs.findIndex(({ a, b }) => sameSkeleton(a, dup.a) && sameSkeleton(b, dup.b));
      const own = this.pairs[at];
      if (own !== undefined) {
        const a = mergePaths(own.a, dup.a, true) ?? own.a;
        const b = mergePaths(own.b, dup.b, true) ?? own.b;
        const when = own.when !== null && sameCondition(own.when, dup.when) ? own.when : null;
        if (!samePath(a, own.a) || !samePath(b, own.b) || when !== own.when) this.pairs[at] = store({ a, b, cause: own.cause, when });
        return;
      }
    }
    this.addDup(dup.a, dup.b, dup.cause, dup.when);
  }

  sameAs(other: State): boolean {
    return (
      this.pairs.length === other.pairs.length &&
      this.pairs.every(({ a, b, when, hash }, i) => {
        const dup = other.pairs[i];
        return dup?.hash === hash && samePath(a, dup.a) && samePath(b, dup.b) && (when === null) === (dup.when === null);
      }) &&
      sameTables(this.aliases, other.aliases, (a, b) => samePath(a.path, b.path)) &&
      sameTables(this.ints, other.ints, sameTerms) &&
      sameTables(this.lengths, other.lengths, (a, b) => a.offset === b.offset && samePath(a.array, b.array)) &&
      samePaths(this.replaced, other.replaced) &&
      samePaths(this.moved, other.moved)
    );
  }
}

/** The first step at which the paths are equal only when two positions are. */
function conditionOf(a: Path, b: Path): Condition | null {
  for (const [i, step] of a.steps.entries()) {
    const other = b.steps[i];
    if (step.kind !== "elem" || other?.kind !== "elem" || mustEqual(step.index, other.index)) continue;
    // A position relative to the end means another number as soon as the length changes.
    const left = withTerm(step.index, END, null);
    const right = withTerm(other.index, END, null);
    return left.length === 0 || right.length === 0 ? null : { left, right };
  }
  return null;
}

function isSameSlotWhen(a: Path, b: Path, { left, right }: Condition): boolean {
  const given = (x: Index, y: Index): boolean => mustEqual(x, y) || (mustEqual(x, left) && mustEqual(y, right)) || (mustEqual(x, right) && mustEqual(y, left));
  if (a.root !== b.root || a.deep || b.deep || a.steps.length !== b.steps.length) return false;
  return a.steps.every((step, i) => {
    const other = b.steps[i];
    if (step.kind === "elem" && other?.kind === "elem") return given(step.index, other.index);
    return other !== undefined && isSameSlot({ root: a.root, steps: [step], deep: false }, { root: a.root, steps: [other], deep: false });
  });
}

function sameCondition(a: Condition, b: Condition | null): boolean {
  return b !== null && sameTerms(a.left, b.left) && sameTerms(a.right, b.right);
}

/** The slots that say something: those that are one slot in every execution and are in no other one of the list. */
function withoutRepeats(paths: readonly Path[]): Path[] {
  const out: Path[] = [];
  for (const path of paths) if (isExactPath(path) && !out.some((slot) => contains(slot, path))) out.push(path);
  return out;
}

function samePaths(a: readonly Path[], b: readonly Path[]): boolean {
  return a.length === b.length && a.every((path) => b.some((other) => samePath(path, other)));
}

function sameTables<V>(a: ReadonlyMap<LocalId, V>, b: ReadonlyMap<LocalId, V>, same: (a: V, b: V) => boolean): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
}

/** One initialisation gives a local the same steps every time; only the positions differ. */
function joinAlias(a: Alias, b: Alias, widen: boolean): Alias {
  const path = mergePaths(a.path, b.path, widen) ?? commonPart(a.path, b.path);
  return { ...a, path };
}

function commonPart(a: Path, b: Path): Path {
  if (a.root !== b.root) return bug("a binding alias names places with two roots");
  let length = 0;
  while (length < a.steps.length && length < b.steps.length && mergePaths(upTo(a, length + 1), upTo(b, length + 1), false) !== null) length++;
  return { ...upTo(a, length), deep: true };
}

function upTo({ root, steps }: Path, length: number): Path {
  return { root, steps: steps.slice(0, length), deep: false };
}

function forgetIndices(path: Path): Path {
  return mapIndices(path, (index) => (index.length === 0 ? index : UNKNOWN));
}

/** Where a slot is when the write at `index` has appended an element; null when it did not exist. */
function appendedPath(path: Path, array: Path, index: Index): Path | null {
  const at = array.steps.length;
  const step = path.steps[at];
  if (step?.kind !== "elem" || relate({ root: path.root, steps: path.steps.slice(0, at), deep: false }, array) === null) return path;
  const written = mustEqual(step.index, index);
  const end = termOf(step.index, END);
  if (written && end !== undefined) return null;
  const next = written ? withTerm(step.index, END, term(END, 0)) : end === undefined ? step.index : withTerm(step.index, END, shiftTerm(end, 1));
  return { ...path, steps: path.steps.map((other, i): Step => (i === at ? { kind: "elem", index: next } : other)) };
}

/** Where a slot is after the change of an array; null when its element has been removed. */
export function changedPath(path: Path, array: Path, change: Change): Path | null {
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

