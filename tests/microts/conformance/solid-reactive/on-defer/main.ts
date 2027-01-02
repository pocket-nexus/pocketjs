// With `defer` the first run only records the dependencies. The run after it has no previous
// input.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);

createEffect(
  on(count, (value, previous) => console.log("deferred", previous === undefined ? "none" : `${previous}`, value), { defer: true }),
);
createEffect(on(count, (value) => console.log("not deferred", value), { defer: false }));

// The memo has no value until its source changes.
const last = createMemo<i32 | undefined>(on(count, (value) => value * 2, { defer: true }));
console.log("memo", last() === undefined);

export function case_first_change(): i32 {
  setCount(2);
  return last() ?? -1;
}
export function case_second_change(): i32 {
  setCount(3);
  return last() ?? -1;
}
