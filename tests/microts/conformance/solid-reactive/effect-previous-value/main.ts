// The callback of an effect receives what its last run returned.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);

createEffect<i32, i32>((previous) => {
  console.log("change", count() - previous);
  return count();
}, 0);

// Without an initial value the first run receives an absent value.
createEffect<i32>((previous) => {
  console.log(previous === undefined ? "first" : "later");
  return 0;
});

export function case_up(): void {
  setCount(5);
}

export function case_down(): void {
  setCount(2);
}

// The value of a write that no run saw is not a previous value.
export function case_two_writes(): void {
  setCount(50);
  setCount(3);
}
