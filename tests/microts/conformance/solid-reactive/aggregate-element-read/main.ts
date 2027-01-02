// An effect that reads one element depends on the whole signal. A memo over the element runs its
// dependents only when the element changed.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [scores, setScores] = createSignal<i32[]>([10, 20, 30]);
const [selected, setSelected] = createSignal<i32>(1);
const current = createMemo(() => scores()[selected()]);

createEffect(() => console.log("element", scores()[1] ?? -1));
createEffect(() => console.log("memo", current() ?? -1));
createEffect(() => {
  let largest: i32 = 0;
  for (const score of scores()) largest = Math.max(largest, score);
  console.log("largest", largest);
});

export function case_another_element(): void {
  setScores((old) => old.with(0, 11));
}
export function case_select(): void {
  setSelected(2);
}
export function case_outside(): i32 {
  setSelected(7);
  return current() ?? -2;
}
