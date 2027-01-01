// A recursive function passes its callback to itself.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Tree {
  name: string;
  children: Tree[];
}

const leaf = (name: string): Tree => ({ name, children: [] });

const sample = (): Tree => ({
  name: "a",
  children: [{ name: "b", children: [leaf("c"), leaf("d")] }, leaf("e")],
});

function walk(tree: Tree, depth: i32, visit: (name: string, depth: i32) => void): void {
  visit(tree.name, depth);
  for (const child of tree.children) walk(child, depth + 1, visit);
}

export function case_assigned_at_every_depth(): string {
  let text = "";
  let deepest: i32 = 0;
  walk(sample(), 0, (name, depth) => {
    text += `${name}${depth}`;
    if (depth > deepest) deepest = depth;
  });
  return `${text} ${deepest}`;
}

export function case_two_callbacks_for_one_function(): i32[] {
  let nodes: i32 = 0;
  let sum: i32 = 0;
  walk(sample(), 1, () => {
    nodes += 1;
  });
  walk(leaf("x"), 5, (_, depth) => {
    sum += depth;
  });
  return [nodes, sum];
}

function visitAll(tree: Tree, enter: (name: string) => void, leave: (name: string) => void): void {
  enter(tree.name);
  for (const child of tree.children) visitAll(child, enter, leave);
  leave(tree.name);
}

export function case_enter_and_leave(): string {
  let text = "";
  let open: i32 = 0;
  visitAll(
    sample(),
    (name) => {
      open += 1;
      text += `<${name}${open}`;
    },
    (name) => {
      open -= 1;
      text += `${name}>`;
    },
  );
  return text;
}

export function case_tree_is_written(): string {
  const rename = (tree: Tree, change: (name: string) => string): void => {
    tree.name = change(tree.name);
    for (const child of tree.children) rename(child, change);
  };
  const tree = sample();
  let calls: i32 = 0;
  rename(tree, (name) => {
    calls += 1;
    return `${name}${calls}`;
  });
  return `${tree.name} ${tree.children.map((child) => child.name).join(" ")} ${tree.children[0]!.children[1]!.name}`;
}

function permutations(values: i32[], from: i32, emit: (values: readonly i32[]) => void): void {
  if (from === values.length) {
    emit(values);
    return;
  }
  for (let i: i32 = from; i < values.length; i++) {
    const held = values[from]!;
    values[from] = values[i]!;
    values[i] = held;
    permutations(values, from + 1, emit);
    values[i] = values[from]!;
    values[from] = held;
  }
}

export function case_array_is_read_by_the_callback(): string[] {
  const out: string[] = [];
  permutations([1, 2, 3], 0, (values) => {
    out.push(values.join(""));
  });
  return out;
}

function ping(left: i32, hit: (side: string) => void): void {
  if (left === 0) return;
  hit("ping");
  pong(left - 1, hit);
}

function pong(left: i32, hit: (side: string) => void): void {
  if (left === 0) return;
  hit("pong");
  ping(left - 1, hit);
}

export function case_two_functions_call_each_other(): string {
  let text = "";
  ping(3, (side) => {
    text += `${side};`;
  });
  return text;
}
