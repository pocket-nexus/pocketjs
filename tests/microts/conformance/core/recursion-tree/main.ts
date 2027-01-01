import { max, type i32 } from "@pocketjs/framework/solid/std";

interface TreeNode {
  value: i32;
  children: TreeNode[];
}

const leaf = (value: i32): TreeNode => ({ value, children: [] });

function sample(): TreeNode {
  return {
    value: 1,
    children: [leaf(2), { value: 3, children: [leaf(4), { value: 5, children: [leaf(6)] }] }, leaf(7)],
  };
}

function sum(node: TreeNode): i32 {
  let total: i32 = node.value;
  for (const child of node.children) total += sum(child);
  return total;
}

export function case_sum(): i32 {
  return sum(sample());
}

function depth(node: TreeNode): i32 {
  let deepest: i32 = 0;
  for (const child of node.children) deepest = max(deepest, depth(child));
  return deepest + 1;
}

export function case_depth(): i32[] {
  return [depth(leaf(0)), depth(sample())];
}

function collect(node: TreeNode, out: i32[]): void {
  out.push(node.value);
  for (const child of node.children) collect(child, out);
}

export function case_preorder(): i32[] {
  const out: i32[] = [];
  collect(sample(), out);
  return out;
}

function doubled(node: TreeNode): TreeNode {
  return { value: node.value * 2, children: node.children.map(doubled) };
}

export function case_map_tree(): TreeNode {
  return doubled({ value: 1, children: [leaf(2), leaf(3)] });
}

function render(node: TreeNode): string {
  if (node.children.length === 0) return `${node.value}`;
  return `${node.value}(${node.children.map((child) => render(child)).join(" ")})`;
}

export function case_render(): string {
  return render(sample());
}

function contains(node: TreeNode, value: i32): boolean {
  return node.value === value || node.children.some((child) => contains(child, value));
}

export function case_contains(): boolean[] {
  return [contains(sample(), 6), contains(sample(), 8)];
}

interface BinaryNode {
  key: i32;
  left?: BinaryNode;
  right?: BinaryNode;
}

function inserted(node: BinaryNode | undefined, key: i32): BinaryNode {
  if (node === undefined) return { key };
  if (key < node.key) return { ...node, left: inserted(node.left, key) };
  return { ...node, right: inserted(node.right, key) };
}

function inOrder(node: BinaryNode | undefined, out: i32[]): void {
  if (node === undefined) return;
  inOrder(node.left, out);
  out.push(node.key);
  inOrder(node.right, out);
}

export function case_binary_tree_order(): i32[] {
  let root: BinaryNode | undefined = undefined;
  for (const key of [5, 2, 8, 1, 9, 3]) root = inserted(root, key);
  const out: i32[] = [];
  inOrder(root, out);
  return out;
}

export function case_binary_tree_shape(): BinaryNode {
  return inserted(inserted(inserted(undefined, 2), 1), 3);
}
