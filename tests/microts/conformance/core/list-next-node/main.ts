// Code that builds a list or a tree writes one node further than the one it goes on to use.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Link {
  n: i32;
  next: Link | null;
}

export function case_second_link(): i32 {
  const head: Link = { n: 1, next: { n: 2, next: null } };
  if (head.next === null) return 0;
  head.next.next = { n: 3, next: null };
  head.next.n += 10;
  return head.next.n * 10 + head.next.next.n;
}

class Tree {
  n: i32;
  left: Tree | null = null;
  right: Tree | null = null;

  constructor(n: i32) {
    this.n = n;
  }

  sum(): i32 {
    return this.n + (this.left?.sum() ?? 0) + (this.right?.sum() ?? 0);
  }
}

export function case_levels(): i32 {
  const root = new Tree(1);
  root.left = new Tree(2);
  root.left.left = new Tree(4);
  root.left.right = new Tree(8);
  root.left.n = 16;
  root.right = new Tree(32);
  return root.sum();
}

export function case_link_out_of_a_list(): string {
  const head: Link = { n: 1, next: { n: 2, next: { n: 3, next: null } } };
  const second = head.next!;
  const third = second.next!;
  second.next = null;
  third.n = 9;
  second.n += third.n;
  return `${head.n} ${head.next!.n} ${third.n}`;
}
