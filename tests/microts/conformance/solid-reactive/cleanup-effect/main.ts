// The cleanups of a run are called before the next run, the last registered first.
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [channel, setChannel] = createSignal<i32>(1);
const [other, setOther] = createSignal<i32>(0);

createEffect(() => {
  const id = channel();
  onCleanup(() => console.log("first cleanup of", id));
  console.log("open", id);
  onCleanup(() => console.log("second cleanup of", id, "channel is", channel()));
});

export function case_change(): void {
  setChannel(2);
  console.log("end of handler");
}
// One run, so one cleanup.
export function case_two_writes(): void {
  setChannel(3);
  setChannel(4);
}
export function case_nothing_changed(): i32 {
  setOther(1);
  return other();
}
