// `label` waits in the round behind a memo that did not change. The effect ahead of it then
// changes the memo. `label` moves to the next round, and runs there once, after the writer.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
// Raises the number to a multiple of four, one step in each round.
createEffect(() => {
  console.log("writer", n());
  if (n() % 4 !== 0) setN(n() + 1);
});
const even = createMemo(() => n() % 2 === 0);
createEffect(() => console.log("label", even() ? "even" : "odd"));

// The number is 2, 3 and 4. The memo is even again when `label` runs, so "odd" is never shown.
export function case_write(): void {
  setN(2);
}
