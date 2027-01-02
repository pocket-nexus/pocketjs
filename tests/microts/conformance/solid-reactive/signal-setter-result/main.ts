// A setter returns the value it was given, or the value its updater returned.
import { createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
const [coarse, setCoarse] = createSignal<i32>(0, { equals: (a, b) => b - a < 10 });
const [left, setLeft] = createSignal<i32>(0);
const [right, setRight] = createSignal<i32>(0);

export function case_value(): i32 {
  return setCount(3);
}

export function case_updater(): i32 {
  return setCount((value) => value + 4);
}

// The result is the argument, also when the comparator keeps the old value.
export function case_suppressed_write(): i32[] {
  const result = setCoarse(9);
  return [result, coarse()];
}

export function case_chained_writes(): i32[] {
  setLeft(setRight(8));
  return [left(), right(), count()];
}
