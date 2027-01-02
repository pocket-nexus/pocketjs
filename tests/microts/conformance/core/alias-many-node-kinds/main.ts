// A tree with many kinds of nodes, each with parts of its own name. The functions call themselves
// for every part, so there are more ways through two nodes than the compiler keeps apart.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Leaf {
  kind: "leaf";
  value: i32;
}
type Tree =
  | Leaf
  | { kind: "add"; augend: Tree; addend: Tree; weight: i32 }
  | { kind: "sub"; minuend: Tree; subtrahend: Tree; weight: i32 }
  | { kind: "mul"; multiplier: Tree; multiplicand: Tree; weight: i32 }
  | { kind: "max"; higher: Tree; lower: Tree; weight: i32 }
  | { kind: "min"; smaller: Tree; larger: Tree; weight: i32 }
  | { kind: "and"; mask: Tree; masked: Tree; weight: i32 }
  | { kind: "or"; bits: Tree; others: Tree; weight: i32 }
  | { kind: "xor"; plain: Tree; key: Tree; weight: i32 }
  | { kind: "left"; kept: Tree; dropped: Tree; weight: i32 }
  | { kind: "right"; skipped: Tree; taken: Tree; weight: i32 }
  | { kind: "equal"; one: Tree; same: Tree; weight: i32 }
  | { kind: "less"; below: Tree; above: Tree; weight: i32 };

const leaf = (value: i32): Tree => ({ kind: "leaf", value });

const add = (l: i32, r: i32): i32 => l + r;
const sub = (l: i32, r: i32): i32 => l - r;
const mul = (l: i32, r: i32): i32 => l * r;
const max = (l: i32, r: i32): i32 => (l > r ? l : r);
const min = (l: i32, r: i32): i32 => (l < r ? l : r);
const bitAnd = (l: i32, r: i32): i32 => l & r;
const bitOr = (l: i32, r: i32): i32 => l | r;
const bitXor = (l: i32, r: i32): i32 => l ^ r;
const equal = (l: i32, r: i32): i32 => (l === r ? 1 : 0);
const less = (l: i32, r: i32): i32 => (l < r ? 1 : 0);

function evaluate(tree: Tree): i32 {
  switch (tree.kind) {
    case "leaf":
      return tree.value;
    case "add":
      return add(evaluate(tree.augend), evaluate(tree.addend));
    case "sub":
      return sub(evaluate(tree.minuend), evaluate(tree.subtrahend));
    case "mul":
      return mul(evaluate(tree.multiplier), evaluate(tree.multiplicand));
    case "max":
      return max(evaluate(tree.higher), evaluate(tree.lower));
    case "min":
      return min(evaluate(tree.smaller), evaluate(tree.larger));
    case "and":
      return bitAnd(evaluate(tree.mask), evaluate(tree.masked));
    case "or":
      return bitOr(evaluate(tree.bits), evaluate(tree.others));
    case "xor":
      return bitXor(evaluate(tree.plain), evaluate(tree.key));
    case "left":
      return evaluate(tree.kept);
    case "right":
      return evaluate(tree.taken);
    case "equal":
      return equal(evaluate(tree.one), evaluate(tree.same));
    case "less":
      return less(evaluate(tree.below), evaluate(tree.above));
  }
}

function weigh(tree: Tree): i32 {
  switch (tree.kind) {
    case "leaf":
      return 1;
    case "add":
      return tree.weight + weigh(tree.augend) + weigh(tree.addend);
    case "sub":
      return tree.weight + weigh(tree.minuend) + weigh(tree.subtrahend);
    case "mul":
      return tree.weight + weigh(tree.multiplier) + weigh(tree.multiplicand);
    case "max":
      return tree.weight + weigh(tree.higher) + weigh(tree.lower);
    case "min":
      return tree.weight + weigh(tree.smaller) + weigh(tree.larger);
    case "and":
      return tree.weight + weigh(tree.mask) + weigh(tree.masked);
    case "or":
      return tree.weight + weigh(tree.bits) + weigh(tree.others);
    case "xor":
      return tree.weight + weigh(tree.plain) + weigh(tree.key);
    case "left":
      return tree.weight + weigh(tree.kept) + weigh(tree.dropped);
    case "right":
      return tree.weight + weigh(tree.skipped) + weigh(tree.taken);
    case "equal":
      return tree.weight + weigh(tree.one) + weigh(tree.same);
    case "less":
      return tree.weight + weigh(tree.below) + weigh(tree.above);
  }
}

function raise(tree: Tree, by: i32): void {
  switch (tree.kind) {
    case "leaf":
      tree.value += by;
      break;
    case "add":
      tree.weight += 1;
      raise(tree.augend, by);
      raise(tree.addend, by);
      break;
    case "sub":
      tree.weight += 1;
      raise(tree.minuend, by);
      raise(tree.subtrahend, by);
      break;
    case "mul":
      tree.weight += 1;
      raise(tree.multiplier, by);
      raise(tree.multiplicand, by);
      break;
    case "max":
      tree.weight += 1;
      raise(tree.higher, by);
      raise(tree.lower, by);
      break;
    case "min":
      tree.weight += 1;
      raise(tree.smaller, by);
      raise(tree.larger, by);
      break;
    case "and":
      tree.weight += 1;
      raise(tree.mask, by);
      raise(tree.masked, by);
      break;
    case "or":
      tree.weight += 1;
      raise(tree.bits, by);
      raise(tree.others, by);
      break;
    case "xor":
      tree.weight += 1;
      raise(tree.plain, by);
      raise(tree.key, by);
      break;
    case "left":
      tree.weight += 1;
      raise(tree.kept, by);
      raise(tree.dropped, by);
      break;
    case "right":
      tree.weight += 1;
      raise(tree.skipped, by);
      raise(tree.taken, by);
      break;
    case "equal":
      tree.weight += 1;
      raise(tree.one, by);
      raise(tree.same, by);
      break;
    case "less":
      tree.weight += 1;
      raise(tree.below, by);
      raise(tree.above, by);
      break;
  }
}

/** A tree with the same leaves, whose objects it shares. */
function mirror(tree: Tree): Tree {
  switch (tree.kind) {
    case "leaf":
      return tree;
    case "add":
      return { kind: "add", augend: mirror(tree.addend), addend: mirror(tree.augend), weight: tree.weight };
    case "sub":
      return { kind: "sub", minuend: mirror(tree.subtrahend), subtrahend: mirror(tree.minuend), weight: tree.weight };
    case "mul":
      return { kind: "mul", multiplier: mirror(tree.multiplicand), multiplicand: mirror(tree.multiplier), weight: tree.weight };
    case "max":
      return { kind: "max", higher: mirror(tree.lower), lower: mirror(tree.higher), weight: tree.weight };
    case "min":
      return { kind: "min", smaller: mirror(tree.larger), larger: mirror(tree.smaller), weight: tree.weight };
    case "and":
      return { kind: "and", mask: mirror(tree.masked), masked: mirror(tree.mask), weight: tree.weight };
    case "or":
      return { kind: "or", bits: mirror(tree.others), others: mirror(tree.bits), weight: tree.weight };
    case "xor":
      return { kind: "xor", plain: mirror(tree.key), key: mirror(tree.plain), weight: tree.weight };
    case "left":
      return { kind: "left", kept: mirror(tree.dropped), dropped: mirror(tree.kept), weight: tree.weight };
    case "right":
      return { kind: "right", skipped: mirror(tree.taken), taken: mirror(tree.skipped), weight: tree.weight };
    case "equal":
      return { kind: "equal", one: mirror(tree.same), same: mirror(tree.one), weight: tree.weight };
    case "less":
      return { kind: "less", below: mirror(tree.above), above: mirror(tree.below), weight: tree.weight };
  }
}

/** A tree of new objects. */
function copy(tree: Tree): Tree {
  switch (tree.kind) {
    case "leaf":
      return { ...tree };
    case "add":
      return { kind: "add", augend: copy(tree.augend), addend: copy(tree.addend), weight: tree.weight };
    case "sub":
      return { kind: "sub", minuend: copy(tree.minuend), subtrahend: copy(tree.subtrahend), weight: tree.weight };
    case "mul":
      return { kind: "mul", multiplier: copy(tree.multiplier), multiplicand: copy(tree.multiplicand), weight: tree.weight };
    case "max":
      return { kind: "max", higher: copy(tree.higher), lower: copy(tree.lower), weight: tree.weight };
    case "min":
      return { kind: "min", smaller: copy(tree.smaller), larger: copy(tree.larger), weight: tree.weight };
    case "and":
      return { kind: "and", mask: copy(tree.mask), masked: copy(tree.masked), weight: tree.weight };
    case "or":
      return { kind: "or", bits: copy(tree.bits), others: copy(tree.others), weight: tree.weight };
    case "xor":
      return { kind: "xor", plain: copy(tree.plain), key: copy(tree.key), weight: tree.weight };
    case "left":
      return { kind: "left", kept: copy(tree.kept), dropped: copy(tree.dropped), weight: tree.weight };
    case "right":
      return { kind: "right", skipped: copy(tree.skipped), taken: copy(tree.taken), weight: tree.weight };
    case "equal":
      return { kind: "equal", one: copy(tree.one), same: copy(tree.same), weight: tree.weight };
    case "less":
      return { kind: "less", below: copy(tree.below), above: copy(tree.above), weight: tree.weight };
  }
}

function sample(): Tree {
  let tree = leaf(1);
  tree = { kind: "equal", one: tree, same: leaf(12), weight: 10 };
  tree = { kind: "less", below: leaf(13), above: tree, weight: 11 };
  tree = { kind: "min", smaller: tree, larger: leaf(6), weight: 4 };
  tree = { kind: "and", mask: leaf(7), masked: tree, weight: 5 };
  tree = { kind: "mul", multiplier: tree, multiplicand: leaf(4), weight: 2 };
  tree = { kind: "sub", minuend: leaf(3), subtrahend: tree, weight: 1 };
  tree = { kind: "left", kept: tree, dropped: leaf(10), weight: 8 };
  tree = { kind: "max", higher: leaf(5), lower: tree, weight: 3 };
  tree = { kind: "xor", plain: leaf(9), key: tree, weight: 7 };
  tree = { kind: "right", skipped: leaf(11), taken: tree, weight: 9 };
  tree = { kind: "or", bits: tree, others: leaf(8), weight: 6 };
  tree = { kind: "add", augend: tree, addend: leaf(2), weight: 0 };
  return tree;
}

const sums = (tree: Tree): string => `${evaluate(tree)} ${weigh(tree)}`;

/** The parts of a tree that is a sum, or the tree itself. */
const partsOf = (tree: Tree): Tree[] => (tree.kind === "add" ? [tree.augend, tree.addend] : [tree]);

export function case_read(): string {
  return sums(sample());
}

export function case_written_through_the_root(): string {
  const tree = sample();
  const before = sums(tree);
  raise(tree, 3);
  return `${before}, ${sums(tree)}`;
}

export function case_shared_leaves_are_read(): string {
  const tree = sample();
  const other = mirror(tree);
  return `${sums(tree)}, ${sums(other)}, ${sums(mirror(other))}`;
}

export function case_shared_leaves_are_written_when_the_first_tree_is_dead(): string {
  const other = mirror(sample());
  raise(other, 2);
  return sums(other);
}

export function case_copy_is_written(): string {
  const tree = sample();
  const other = copy(tree);
  raise(other, 5);
  return `${sums(tree)}, ${sums(other)}`;
}

export function case_part_is_replaced(): string {
  const tree: Tree = { kind: "add", augend: sample(), addend: leaf(4), weight: 1 };
  raise(tree.augend, 1);
  tree.addend = mirror(tree.addend);
  raise(tree, 1);
  return `${sums(tree)}, ${partsOf(tree).map(evaluate).join(" ")}`;
}
