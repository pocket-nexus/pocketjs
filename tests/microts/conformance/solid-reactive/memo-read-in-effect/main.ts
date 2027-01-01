// An effect runs a memo by reading it. The signals the memo reads are no dependencies of the
// effect, and the cleanup the memo registers belongs to the memo.
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [request, setRequest] = createSignal<i32>(0);
const [level, setLevel] = createSignal<i32>(0);
const isHigh = createMemo(() => {
  const value = level();
  onCleanup(() => console.log("cleanup of", value));
  return value > 10;
});
createEffect(() => {
  const value = request();
  setLevel(value);
  console.log("effect", value, isHigh());
});

// The write makes the memo stale, and the read after it runs the memo inside the effect.
export function case_memo_runs_in_the_effect(): void {
  setRequest(20);
}
// The memo runs and stays true.
export function case_source_of_the_memo(): void {
  setLevel(30);
}
// The level keeps its value, so the effect runs and the memo does not.
export function case_effect_alone(): void {
  setRequest(30);
}
