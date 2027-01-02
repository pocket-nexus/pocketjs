// A recursion that does not end stops the function that started it, and the next one runs.
// The depth it reaches differs between the runners, so nothing here observes it.
import type { i32 } from "@pocketjs/framework/solid/std";

export let calls: i32 = 0;
export const probes = ["calls"];

function down(n: i32): i32 {
  return n === -1 ? 0 : 1 + down(n + 1);
}

export function case_trap_direct(): i32 {
  return down(0);
}

function isEven(n: i32): boolean {
  return n === -1 || !isOdd(n + 1);
}

function isOdd(n: i32): boolean {
  return n !== -1 && !isEven(n + 1);
}

export function case_trap_mutual(): boolean {
  return isEven(0);
}

interface Task {
  n: i32;
  run: (task: Task) => i32;
}

function again(task: Task): i32 {
  return 1 + task.run(task);
}

export function case_trap_function_in_field(): i32 {
  return again({ n: 1, run: again });
}

let step: (n: i32) => i32 = (n) => n;

export function case_trap_stored_lambda(): i32 {
  step = (n) => step(n + 1) + 1;
  return step(0);
}

class Walker {
  by: i32 = 1;
  walk(n: i32): i32 {
    return n === -1 ? 0 : this.walk(n + this.by) + 1;
  }
}

export function case_trap_method(): i32 {
  return new Walker().walk(0);
}

function apply(f: (n: i32) => i32, n: i32): i32 {
  return f(n) + 1;
}

function throughCallback(n: i32): i32 {
  return n === -1 ? 0 : apply((m) => throughCallback(m + 1), n);
}

export function case_trap_callback_of_function(): i32 {
  return throughCallback(0);
}

function throughMap(n: i32): i32 {
  if (n === -1) return 0;
  return [n, n].map((m) => throughMap(m + 1))[0]!;
}

export function case_trap_callback_of_map(): i32 {
  return throughMap(0);
}

// The comparison runs below the calls of the sort. The array is long enough for its merges.
function throughSort(n: i32): i32 {
  if (n === -1) return 0;
  const items: i32[] = [];
  for (let i: i32 = 0; i < 100; i++) items.push((i * 7) % 100);
  items.sort((a, b) => (a === 50 && b > 0 ? throughSort(n + 1) : a - b));
  return items[0]!;
}

export function case_trap_comparison_of_sort(): i32 {
  return throughSort(0);
}

function build(n: i32): string[] {
  if (n === -1) return [];
  const text = `item ${n}`;
  const rest = build(n + 1);
  rest.push(text);
  return rest;
}

// The values of every open call are released.
export function case_trap_with_values(): i32 {
  return build(0).length;
}

function sumTo(n: i32): i32 {
  return n === 0 ? 0 : n + sumTo(n - 1);
}

export function case_recursion_that_ends(): i32 {
  calls = calls + 1;
  return sumTo(50);
}
