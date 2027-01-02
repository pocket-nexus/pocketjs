// A reaction that read no signal in its last run never runs again.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
let plain: i32 = 1;
let enabled = true;

createEffect(() => console.log("plain", plain));
const fromPlain = createMemo(() => plain * 2);
createEffect(() => {
  if (enabled) console.log("enabled", count());
  else console.log("disabled");
});

// A module variable is not reactive.
export function case_plain_variable(): i32 {
  plain = 5;
  return fromPlain();
}
// The run reads the variable first and then no signal, so it is the last one.
export function case_last_run(): void {
  enabled = false;
  setCount(1);
}
export function case_never_again(): void {
  enabled = true;
  setCount(2);
}
