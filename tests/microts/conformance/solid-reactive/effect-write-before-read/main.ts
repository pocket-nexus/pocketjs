// An effect that writes a signal before it reads it does not run again: at the write, this run has
// not read the signal yet. What the last run read does not count.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(0);
const [scaled, setScaled] = createSignal<i32>(0);
createEffect(() => {
  setScaled(source() * 2);
  console.log("scaled", scaled());
});

export function case_source(): void {
  setSource(1);
}
// A write from outside runs the effect once, and the effect puts its own value back.
export function case_written_by_hand(): i32 {
  return setScaled(9);
}
export function case_value(): i32 {
  return scaled();
}
