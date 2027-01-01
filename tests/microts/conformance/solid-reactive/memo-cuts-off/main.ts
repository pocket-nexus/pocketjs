// A memo whose value did not change does not run its dependents.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
const even = createMemo(() => count() % 2 === 0);
const label = createMemo(() => {
  console.log("label");
  return even() ? "even" : "odd";
});

createEffect(() => console.log("effect", label()));

export function case_same_parity(): void {
  setCount(3);
}

export function case_other_parity(): void {
  setCount(4);
}

// Reading the memo in the function does not change what the flush does.
export function case_read_while_unchanged(): string {
  setCount(6);
  return label();
}
