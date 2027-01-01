// What a cleanup of an effect reads is no dependency of the effect.
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [channel, setChannel] = createSignal<i32>(1);
const [reason, setReason] = createSignal("none");
createEffect(() => {
  const id = channel();
  console.log("open", id);
  onCleanup(() => console.log("close", id, reason()));
});

export function case_change(): void {
  setChannel(2);
}
export function case_read_by_the_cleanup(): void {
  setReason("error");
}
export function case_change_again(): void {
  setChannel(3);
}
