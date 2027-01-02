// One literal reads an object and a part of it, or spreads it and keeps it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Tree {
  key: i32;
  at: [i32, string];
}

const pair = (n: i32): { tree: Tree } => ({ tree: { key: n, at: [n, "at"] } });

export function case_whole_first(): { whole: Tree; at: [i32, string] } {
  const tree = pair(4).tree;
  return { whole: tree, at: tree.at };
}

export function case_part_first(): [string, Tree] {
  const tree = pair(4).tree;
  const made: [string, Tree] = [tree.at[1], tree];
  return made;
}

interface Row {
  n: i32;
  list: i32[];
}

export function case_element_and_array(): Row {
  const row: Row = { n: 1, list: [8] };
  const next: Row = { n: row.list[0]!, list: row.list };
  return next;
}

interface Node {
  key: i32;
  right?: Node;
}

const insert = (node: Node | undefined): Node => {
  if (!node) return { key: 0 };
  return { ...node, right: node };
};

export function case_spread_and_whole(): Node {
  return insert({ key: 1 });
}

interface Labels {
  key: i32;
  tags: string[];
}

const beside = (whole: Labels, part: string[]): { whole: Labels; part: string[] } => ({ whole, part });

// The second argument is read for the last time while the first one waits for the call.
export function case_argument_beside_its_part(): string {
  const labels: Labels = { key: 1, tags: ["a", "b"] };
  const { whole, part } = beside(labels, labels.tags);
  return `${whole.key} ${whole.tags.join("")} ${part.join("")}`;
}
