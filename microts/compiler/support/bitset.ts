import { assert } from "./assert.ts";

/** Word and bit numbers are computed with 32-bit operators, which bounds the members. */
const MAX_CAPACITY = 2 ** 31;

/**
 * A set of integers in `0 .. capacity-1`. Binary operations require equal capacities.
 * The mutating ones return whether the receiver changed, which drives fixpoints.
 */
export class BitSet<I extends number = number> {
  private readonly words: Uint32Array;

  constructor(readonly capacity: number) {
    assert(Number.isInteger(capacity) && capacity >= 0 && capacity <= MAX_CAPACITY, `invalid BitSet capacity ${capacity}`);
    this.words = new Uint32Array((capacity + 31) >>> 5);
  }

  /** `I` is not inferred from the members: literal arguments would give a set of literals. */
  static of<I extends number = number>(capacity: number, members: Iterable<NoInfer<I>>): BitSet<I> {
    const out = new BitSet<I>(capacity);
    for (const i of members) out.set(i);
    return out;
  }

  /** Number of members. */
  get size(): number {
    let count = 0;
    for (const word of this.words) count += popcount(word);
    return count;
  }

  get isEmpty(): boolean {
    return this.words.every((word) => word === 0);
  }

  has(i: I): boolean {
    this.check(i);
    return (this.word(i >>> 5) & (1 << (i & 31))) !== 0;
  }

  /** Adds a member; returns whether it was absent. */
  set(i: I): boolean {
    this.check(i);
    return this.store(i >>> 5, this.word(i >>> 5) | (1 << (i & 31)));
  }

  /** Removes a member; returns whether it was present. */
  clear(i: I): boolean {
    this.check(i);
    return this.store(i >>> 5, this.word(i >>> 5) & ~(1 << (i & 31)));
  }

  unionWith(other: BitSet<I>): boolean {
    return this.combine(other, (a, b) => a | b);
  }

  intersectWith(other: BitSet<I>): boolean {
    return this.combine(other, (a, b) => a & b);
  }

  subtract(other: BitSet<I>): boolean {
    return this.combine(other, (a, b) => a & ~b);
  }

  equals(other: BitSet<I>): boolean {
    return this.capacity === other.capacity && this.words.every((word, w) => word === other.word(w));
  }

  clone(): BitSet<I> {
    const out = new BitSet<I>(this.capacity);
    out.words.set(this.words);
    return out;
  }

  /**
   * Members in ascending order. Changes made while it runs are observed: a removed
   * member is skipped, an added one is visited if it is above the current member.
   */
  *[Symbol.iterator](): IterableIterator<I> {
    for (let w = 0; w < this.words.length; w++) {
      let above = ~0;
      for (let rest = this.word(w); rest !== 0; rest = this.word(w) & above) {
        const lowest = 31 - Math.clz32(rest & -rest);
        // -2 << 31 is 0: nothing in this word is above bit 31.
        above = -2 << lowest;
        // Only values that passed through `set` are members, so this number is an I.
        yield ((w << 5) + lowest) as I;
      }
    }
  }

  private combine(other: BitSet<I>, op: (a: number, b: number) => number): boolean {
    assert(this.capacity === other.capacity, `BitSet capacities differ: ${this.capacity} and ${other.capacity}`);
    let changed = false;
    for (let w = 0; w < this.words.length; w++) {
      if (this.store(w, op(this.word(w), other.word(w)))) changed = true;
    }
    return changed;
  }

  private word(w: number): number {
    return this.words[w] ?? 0;
  }

  /** Bitwise results are signed; they are compared as the unsigned value that is stored. */
  private store(w: number, value: number): boolean {
    const next = value >>> 0;
    if (this.word(w) === next) return false;
    this.words[w] = next;
    return true;
  }

  private check(i: number): void {
    assert(Number.isInteger(i) && i >= 0 && i < this.capacity, `${i} is outside a BitSet of capacity ${this.capacity}`);
  }
}

function popcount(word: number): number {
  let v = word - ((word >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
