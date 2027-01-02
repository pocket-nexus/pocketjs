// What is known of the integers that are stored in fields, in module-level variables and in
// cells, as the positions they can be: `this.items[this.head]`.
//
// An entry gives the number a slot holds now, relative to constants and to integer variables,
// as `State.ints` does for a variable. A read of a slot of which no such number is known makes
// one: a temporary stands for the value the slot has, and nothing assigns the temporary. So two
// reads of one slot give one position when no write lies between them, whatever the value is.
//
// **Why two equal positions are one number.** An entry is made by a read or by an assignment of
// the slot, and both give the value the slot has then. It is dropped at every write that can
// reach the slot: a store to it or to an object around it, and a call whose summary lists such a
// write (the summary has every write of what the call runs). Where elements move, the path of
// the entry moves with them, and it is dropped when that path is not one slot any more. A write
// through another name of the object is not seen here. It makes this name old, and a program
// that reads the slot by it afterwards is rejected.

import { hull, type Index, sameTerms, UNKNOWN, widened } from "./alias-index.ts";
import { isExactPath, isSameSlot, type Path, relate, type Root, samePath } from "./alias-paths.ts";

interface Entry {
  readonly path: Path;
  readonly value: Index;
}

/**
 * The number of slots whose number is known at one point. Each operation compares its slot with
 * all of them, and an object can have thousands of fields. The slot whose number has been known
 * for the longest time is left out, and its next read gives a position of its own.
 */
const MOST_SLOTS = 64;

export class SlotNumbers {
  constructor(private entries: readonly Entry[] = []) {}

  clone(): SlotNumbers {
    return new SlotNumbers(this.entries);
  }

  at(path: Path): Index {
    return this.entries.find((entry) => isSameSlot(entry.path, path))?.value ?? UNKNOWN;
  }

  set(path: Path, value: Index): void {
    const others = this.entries.filter((entry) => !isSameSlot(entry.path, path));
    this.entries = value.length === 0 || !isExactPath(path) ? others : [...others.slice(1 - MOST_SLOTS), { path, value }];
  }

  /** The slot gets another value, and so does every slot below it. */
  forget(slot: Path): void {
    this.keep(({ path }) => (relate(slot, path)?.above ?? null) === null);
  }

  /** `map` gives the slot a path leads to after a change of storage; null for one that is gone. */
  move(map: (path: Path) => Path | null): void {
    this.replace(({ path, value }) => {
      const next = map(path);
      return next === null || !isExactPath(next) ? null : { path: next, value };
    });
  }

  /** An integer variable gets another value, which `map` applies to what is relative to it. */
  assign(map: (value: Index) => Index): void {
    this.replace(({ path, value }) => ({ path, value: map(value) }));
  }

  prune(isNamed: (root: Root) => boolean): void {
    this.keep(({ path }) => isNamed(path.root));
  }

  /** Keeps what holds here and in `other`. */
  join(other: SlotNumbers, widen: boolean): void {
    if (this.entries === other.entries) return;
    this.replace(({ path, value }) => {
      const next = other.entries.find((entry) => samePath(entry.path, path));
      return next === undefined ? null : { path, value: (widen ? widened : hull)(value, next.value) };
    });
  }

  sameAs(other: SlotNumbers): boolean {
    if (this.entries === other.entries) return true;
    return this.entries.length === other.entries.length && this.entries.every(({ path, value }) => other.entries.some((entry) => samePath(entry.path, path) && sameTerms(entry.value, value)));
  }

  private keep(isKept: (entry: Entry) => boolean): void {
    if (!this.entries.every(isKept)) this.entries = this.entries.filter(isKept);
  }

  private replace(map: (entry: Entry) => Entry | null): void {
    if (this.entries.length === 0) return;
    this.entries = this.entries.flatMap((entry) => {
      const next = map(entry);
      if (next === null || next.value.length === 0) return [];
      return next.path === entry.path && next.value === entry.value ? [entry] : [next];
    });
  }
}
