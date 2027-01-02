// The entry module exports a function that takes a function: the host cannot call it, and its callback is used in the call alone.
import type { i32 } from "@pocketjs/framework/solid/std";

export const each = (items: readonly i32[], visit: (item: i32) => void): void => {
  for (const item of items) visit(item);
};

export function twice(run: (round: i32) => void): void {
  run(1);
  run(2);
}

export function forward(items: readonly i32[], visit: (item: i32) => void): void {
  twice((round) => { each(items, (item) => visit(item * round)); });
}

export function case_sum(): i32 {
  let sum: i32 = 0;
  each([1, 2], (item) => { sum += item; });
  return sum;
}

export function case_declared_function(): i32 {
  let sum: i32 = 0;
  twice((round) => { sum += round; });
  return sum;
}

export function case_passed_on(): i32 {
  let sum: i32 = 0;
  forward([1, 2], (item) => { sum += item; });
  return sum;
}

export function case_array_in_use(): i32[] {
  const seen: i32[] = [];
  each([1, 2], (item) => { seen.push(item); });
  seen.push(3);
  return seen;
}
