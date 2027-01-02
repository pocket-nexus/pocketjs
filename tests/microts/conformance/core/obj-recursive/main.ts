import type { i32 } from "@pocketjs/framework/solid/std";

interface ListNode {
  value: i32;
  next?: ListNode;
}

const cons = (value: i32, next: ListNode | undefined): ListNode => ({ value, next });

function fromArray(values: readonly i32[]): ListNode | undefined {
  let head: ListNode | undefined = undefined;
  for (let i: i32 = values.length - 1; i >= 0; i--) head = cons(values[i]!, head);
  return head;
}

function length(node: ListNode | undefined): i32 {
  return node === undefined ? 0 : 1 + length(node.next);
}

export function case_build(): ListNode | undefined {
  return fromArray([1, 2, 3]);
}

export function case_empty(): ListNode | undefined {
  return fromArray([]);
}

export function case_length(): i32[] {
  return [length(undefined), length(fromArray([5])), length(fromArray([5, 6, 7, 8]))];
}

export function case_sum_by_recursion(): i32 {
  const sum = (node: ListNode | undefined): i32 => (node === undefined ? 0 : node.value + sum(node.next));
  return sum(fromArray([10, 20, 30]));
}

export function case_walk_by_loop(): i32[] {
  const out: i32[] = [];
  let node = fromArray([4, 5, 6]);
  while (node !== undefined) {
    out.push(node.value);
    node = node.next;
  }
  return out;
}

export function case_map_by_recursion(): ListNode | undefined {
  const negated = (node: ListNode | undefined): ListNode | undefined =>
    node === undefined ? undefined : cons(-node.value, negated(node.next));
  return negated(fromArray([1, 2]));
}

export function case_path(): (i32 | undefined)[] {
  const list = fromArray([1, 2]);
  return [list?.next?.value, list?.next?.next?.value];
}

export function case_link_behind_a_name(): ListNode | undefined {
  const list = fromArray([1, 2, 3]);
  const second = list?.next;
  if (second !== undefined) {
    second.next = { value: 8, next: { value: 9 } };
    second.value += 10;
  }
  return list;
}

interface SearchTree {
  value: i32;
  left?: SearchTree;
  right?: SearchTree;
}

export function case_search_tree(): i32[] {
  const insert = (tree: SearchTree, value: i32): void => {
    if (value < tree.value) {
      const left = tree.left;
      if (left !== undefined) insert(left, value);
      else tree.left = { value };
    } else {
      const right = tree.right;
      if (right !== undefined) insert(right, value);
      else tree.right = { value };
    }
  };
  const root: SearchTree = { value: 5 };
  for (const value of [2, 8, 1, 3, 9]) insert(root, value);
  const out: i32[] = [];
  const walk = (tree: SearchTree | undefined): void => {
    if (tree === undefined) return;
    walk(tree.left);
    out.push(tree.value);
    walk(tree.right);
  };
  walk(root);
  return out;
}
