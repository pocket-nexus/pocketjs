// Disposal runs the cleanups at once, in the function that disposes: those of the effects, the
// last created first, and then those of the root. The effects are gone, and the signals work on.
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const stop = createRoot((dispose) => {
  onCleanup(() => console.log("root cleanup, first"));
  createEffect(() => {
    console.log("effect", n());
    onCleanup(() => console.log("cleanup of effect"));
  });
  createEffect(() => {
    const value = n();
    onCleanup(() => console.log("cleanup of second", value));
  });
  onCleanup(() => console.log("root cleanup, last"));
  return dispose;
});

export function case_running(): void {
  setN(2);
}
export function case_dispose(): i32 {
  stop();
  console.log("end of handler");
  return n();
}
export function case_write(): i32 {
  setN(3);
  return n();
}
export function case_dispose_again(): void {
  stop();
}
