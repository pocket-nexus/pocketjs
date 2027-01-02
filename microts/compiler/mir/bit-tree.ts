/**
 * Sets of small integers that share their storage. The states of a dataflow problem differ
 * little from one statement to the next, so a copy shares everything with its original,
 * and a change copies the path to the one word it changes. The union of two sets that come
 * from one state visits what has changed since and nothing else.
 */

import { assert } from "../support/assert.ts";

/** A word of 32 members, or the children of an inner node. An empty subtree is 0 at every level. */
type Node = number | readonly Node[];

/** An inner node has 8 children. */
const BITS = 3;
const WIDTH = 1 << BITS;

export class BitTree<I extends number = number> {
  private root: Node = 0;
  /** The number of inner levels. */
  private readonly levels: number;

  constructor(readonly capacity: number) {
    let levels = 0;
    while (32 * WIDTH ** levels < capacity) levels++;
    this.levels = levels;
  }

  clone(): BitTree<I> {
    const copy = new BitTree<I>(this.capacity);
    copy.root = this.root;
    return copy;
  }

  get isEmpty(): boolean {
    return this.root === 0;
  }

  has(i: I): boolean {
    this.check(i);
    let node = this.root;
    for (let level = this.levels; level > 0; level--) {
      if (typeof node === "number") return false;
      node = node[childAt(i, level)] ?? 0;
    }
    return typeof node === "number" && (node & (1 << (i & 31))) !== 0;
  }

  set(i: I): void {
    this.check(i);
    this.root = withBit(this.root, this.levels, i, true);
  }

  clear(i: I): void {
    this.check(i);
    this.root = withBit(this.root, this.levels, i, false);
  }

  /** Returns whether the receiver changed. */
  unionWith(other: BitTree<I>): boolean {
    assert(this.capacity === other.capacity, `BitTree capacities differ: ${this.capacity} and ${other.capacity}`);
    const before = this.root;
    this.root = union(before, other.root);
    return this.root !== before;
  }

  /** The members in ascending order, as they are when the iteration starts. */
  *[Symbol.iterator](): IterableIterator<I> {
    // Only values that passed through `set` are members, so each number is an I.
    for (const i of members(this.root, this.levels, 0)) yield i as I;
  }

  private check(i: number): void {
    assert(Number.isInteger(i) && i >= 0 && i < this.capacity, `${i} is outside a BitTree of capacity ${this.capacity}`);
  }
}

function childAt(i: number, level: number): number {
  return (i >>> (5 + BITS * (level - 1))) & (WIDTH - 1);
}

/** The same node when it has the bit as wanted already. */
function withBit(node: Node, level: number, i: number, wanted: boolean): Node {
  if (level === 0) {
    const word = typeof node === "number" ? node : 0;
    const bit = 1 << (i & 31);
    return wanted ? word | bit : word & ~bit;
  }
  if (typeof node === "number" && !wanted) return node;
  const at = childAt(i, level);
  const before = typeof node === "number" ? 0 : (node[at] ?? 0);
  const after = withBit(before, level - 1, i, wanted);
  if (after === before) return node;
  const children: Node[] = typeof node === "number" ? new Array<Node>(WIDTH).fill(0) : node.slice();
  children[at] = after;
  return after === 0 && children.every((child) => child === 0) ? 0 : children;
}

/** One of the two nodes when it has the members of both. */
function union(a: Node, b: Node): Node {
  if (a === b || b === 0) return a;
  if (a === 0) return b;
  if (typeof a === "number" || typeof b === "number") return typeof a === "number" && typeof b === "number" ? a | b : a;
  const joined = a.map((child, i) => union(child, b[i] ?? 0));
  if (joined.every((child, i) => child === a[i])) return a;
  return joined.every((child, i) => child === b[i]) ? b : joined;
}

function* members(node: Node, level: number, first: number): IterableIterator<number> {
  if (typeof node !== "number") {
    const size = 32 * WIDTH ** (level - 1);
    for (const [i, child] of node.entries()) if (child !== 0) yield* members(child, level - 1, first + i * size);
    return;
  }
  for (let rest = node; rest !== 0; rest &= rest - 1) yield first + (31 - Math.clz32(rest & -rest));
}
