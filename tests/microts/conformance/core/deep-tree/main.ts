// A tree of two branches that is deep in one of them, in the other, and in both in turn.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Tree {
  v: i32;
  left: Tree | null;
  right: Tree | null;
}

function leaf(v: i32): Tree {
  return { v, left: null, right: null };
}

export function case_deep_left(): i32 {
  let tree = leaf(0);
  for (let i: i32 = 1; i < 100000; i++) tree = { v: i, left: tree, right: null };
  return tree.v;
}

export function case_deep_right(): i32 {
  let tree = leaf(0);
  for (let i: i32 = 1; i < 100000; i++) tree = { v: i, left: null, right: tree };
  return tree.v;
}

export function case_in_turn_with_leaves(): i32 {
  let tree = leaf(0);
  for (let i: i32 = 1; i < 100000; i++) tree = i % 2 === 0 ? { v: i, left: tree, right: leaf(-i) } : { v: i, left: leaf(-i), right: tree };
  return tree.v;
}

function full(depth: i32): Tree | null {
  return depth === 0 ? null : { v: depth, left: full(depth - 1), right: full(depth - 1) };
}

export function case_full(): i32 {
  const tree = full(12);
  return tree === null ? 0 : tree.v;
}

interface Branch {
  label: string;
  parts: [Branch | null, Branch | null];
  more: Branch | null;
}

// Two of the links are in a tuple.
export function case_links_in_tuple(): string {
  let branch: Branch = { label: "end", parts: [null, null], more: null };
  for (let i: i32 = 0; i < 50000; i++) {
    const other: Branch = { label: "side", parts: [null, null], more: null };
    branch = i % 2 === 0 ? { label: `b${i}`, parts: [other, branch], more: null } : { label: `b${i}`, parts: [branch, null], more: other };
  }
  return branch.label;
}
