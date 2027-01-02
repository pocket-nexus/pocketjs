// An effect reads a memo that is not up to date. The memo calls its cleanup before it runs, and
// stock Solid tracks what the cleanup reads as a dependency of the effect.
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [request, setRequest] = createSignal<i32>(0);
const [stored, setStored] = createSignal<i32>(0);
const [reason, setReason] = createSignal("none");
const copy = createMemo(() => {
  const value = stored();
  onCleanup(() => console.log("cleanup", value, reason()));
  return value;
});
createEffect(() => {
  const value = request();
  setStored(value);
  console.log("effect", value, copy());
});

// No run of the effect ran a cleanup yet.
export function case_before(): void {
  setReason("early");
}
export function case_pull(): void {
  setRequest(1);
}
// The effect runs, although neither it nor the memo reads the signal.
export function case_read_by_the_cleanup(): void {
  setReason("late");
}
