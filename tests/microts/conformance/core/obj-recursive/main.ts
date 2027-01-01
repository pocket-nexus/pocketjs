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
