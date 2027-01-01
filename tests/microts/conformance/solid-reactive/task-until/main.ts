// The condition of `until` is read at the start of a frame and brings a memo up to date. The task
// goes on in the frame after the one that made the condition true.
import { createEffect, createMemo, createSignal } from "solid-js";
import { until, type i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
const isFull = createMemo(() => count() > 2);
createEffect(() => console.log("effect", count()));

async function emptyWhenFull(): Promise<void> {
  await until(() => isFull());
  console.log("full", count());
  setCount(0);
}

export function case_start(): void {
  emptyWhenFull();
}
export function case_not_full(): void {
  setCount(2);
}
export function case_full(): void {
  setCount(3);
  console.log("end of handler");
}
export function case_emptied(): i32 {
  return count();
}
