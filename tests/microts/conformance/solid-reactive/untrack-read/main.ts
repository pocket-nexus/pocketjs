// A read inside untrack gives the current value and no dependency.
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(10);
const doubled = createMemo(() => b() * 2);

createEffect(() => console.log("effect", a(), untrack(b), untrack(() => doubled() + 1)));
const sum = createMemo(() => a() + untrack(() => b()));

export function case_untracked_source(): i32 {
  setB(20);
  return sum();
}
export function case_tracked_source(): i32 {
  setA(2);
  return sum();
}
// The memo that is read untracked is up to date when both change in one frame.
export function case_both(): void {
  setB(30);
  setA(3);
}
// Outside a reaction untrack is a call.
export function case_outside(): i32 {
  return untrack(() => a() + b());
}
