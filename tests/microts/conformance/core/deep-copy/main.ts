// Values nested deep that a program copies. A copy of a chain is a loop, as long as the chain.
// A copy of nested arrays, or of a tree that grows to the right, recurses.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Node {
  readonly v: i32;
  readonly next: Node | null;
}

interface Item {
  readonly v: i32;
  readonly children: readonly Item[];
}

interface Tree {
  readonly v: i32;
  readonly left: Tree | null;
  readonly right: Tree | null;
}

function chain(length: i32): Node {
  let node: Node = { v: 0, next: null };
  for (let i: i32 = 1; i < length; i++) node = { v: i, next: node };
  return node;
}

function nested(depth: i32): Item {
  let item: Item = { v: 0, children: [] };
  for (let i: i32 = 1; i < depth; i++) item = { v: i, children: [item] };
  return item;
}

function leaning(depth: i32): Tree {
  let tree: Tree = { v: 0, left: null, right: null };
  for (let i: i32 = 1; i < depth; i++) tree = { v: i, left: { v: -i, left: null, right: null }, right: tree };
  return tree;
}

/** The values of `all` stay, so each result of it is another list with copies. */
function twice<T>(all: readonly T[]): T[] {
  const out: T[] = [];
  for (const value of all) {
    out.push(value);
    out.push(value);
  }
  return out;
}

export function case_chain(): i32[] {
  const all = [chain(100000)];
  return twice(all).map((node) => node.v + all.length);
}

export function case_small_arrays(): Item[] {
  return twice([nested(3), nested(1)]);
}

export function case_small_trees(): Tree[] {
  return twice([leaning(3), leaning(1)]);
}

export function case_nested_arrays(): i32[] {
  const all = [nested(100)];
  return twice(all).map((item) => item.v + all.length);
}

export function case_tree(): i32[] {
  const all = [leaning(100)];
  return twice(all).map((tree) => tree.v + all.length);
}
