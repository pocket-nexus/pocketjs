import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Stack<T> {
  items: T[];
  limit: i32;
}

const createStack = <T>(limit: i32): Stack<T> => ({ items: [], limit });

function push<T>(stack: Stack<T>, item: T): boolean {
  if (stack.items.length >= stack.limit) return false;
  stack.items.push(item);
  return true;
}

function pop<T>(stack: Stack<T>): T | undefined {
  return stack.items.pop();
}

function peek<T>(stack: Stack<T>): T | undefined {
  return stack.items[stack.items.length - 1];
}

export function case_stack_of_numbers(): Stack<i32> {
  const stack = createStack<i32>(2);
  push(stack, 1);
  push(stack, 2);
  push(stack, 3);
  return stack;
}

export function case_stack_results(): string {
  const stack = createStack<i32>(1);
  const accepted = push(stack, 4);
  const refused = push(stack, 5);
  return `${accepted} ${refused} ${peek(stack)} ${pop(stack)} ${pop(stack)}`;
}

export function case_stack_of_strings(): string[] {
  const stack = createStack<string>(10);
  for (const word of ["a", "b", "c"]) push(stack, word);
  const top = pop(stack) ?? "";
  return [top, ...stack.items];
}

export function case_stack_of_objects(): i32 {
  const stack = createStack<{ cost: i32 }>(4);
  push(stack, { cost: 3 });
  push(stack, { cost: 4 });
  let total: i32 = 0;
  let next = pop(stack);
  while (next !== undefined) {
    total = total * 10 + next.cost;
    next = pop(stack);
  }
  return total;
}

interface Box<T> {
  value: T;
  label: string;
}

const mapBox = <T, U>(box: Box<T>, convert: (value: T) => U): Box<U> => ({ value: convert(box.value), label: box.label });

export function case_box(): Box<string> {
  const box: Box<f64> = { value: 1.5, label: "b" };
  return mapBox(box, (value) => `${value * 2}`);
}

interface Entry<K, V> {
  key: K;
  value: V;
}

function lookup<K extends string, V>(entries: readonly Entry<K, V>[], key: K): V | undefined {
  return entries.find((entry) => entry.key === key)?.value;
}

export function case_entries(): (i32 | undefined)[] {
  const entries: Entry<string, i32>[] = [
    { key: "a", value: 1 },
    { key: "b", value: 2 },
  ];
  return [lookup(entries, "b"), lookup(entries, "c")];
}

type Loaded<T> = { state: "pending" } | { state: "done"; value: T };

const valueOf = <T>(loaded: Loaded<T>, fallback: T): T => (loaded.state === "done" ? loaded.value : fallback);

export function case_generic_union(): string {
  const text: Loaded<string> = { state: "done", value: "ok" };
  const number: Loaded<i32> = { state: "pending" };
  const fallback: i32 = -1;
  return `${valueOf(text, "none")} ${valueOf(number, fallback)}`;
}

type Tree<T> = { value: T; children: Tree<T>[] };

function flatten<T>(tree: Tree<T>): T[] {
  return [tree.value, ...tree.children.flatMap((child) => flatten(child))];
}

export function case_generic_recursive_type(): string[] {
  const tree: Tree<string> = {
    value: "a",
    children: [
      { value: "b", children: [] },
      { value: "c", children: [{ value: "d", children: [] }] },
    ],
  };
  return flatten(tree);
}
