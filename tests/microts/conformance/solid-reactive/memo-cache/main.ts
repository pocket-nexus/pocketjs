// A read runs the memo when a source changed since its last run, and returns the cache otherwise.
import { createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

export let runs: i32 = 0;
export const probes = ["runs"];

const [count, setCount] = createSignal<i32>(1);
const square = createMemo(() => {
  runs += 1;
  return count() * count();
});

export function case_many_reads(): i32 {
  return square() + square() + square();
}

// The read within the function runs the memo, and the flush has nothing left to do.
export function case_read_after_write(): i32[] {
  const before = square();
  setCount(3);
  return [before, square(), square(), runs];
}

export function case_read_after_each_write(): i32[] {
  setCount(4);
  const first = square();
  setCount(5);
  const second = square();
  return [first, second];
}

// Without a read between them, two writes are one run.
export function case_two_writes(): void {
  setCount(6);
  setCount(7);
}

export function case_write_after_read(): i32 {
  setCount(8);
  const value = square();
  setCount(9);
  return value;
}
