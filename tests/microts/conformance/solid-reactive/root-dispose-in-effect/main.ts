// An effect disposes a root: an effect of that root that waits in the same round does not run.
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
let stop = (): void => {};
createEffect(() => {
  console.log("outer", n());
  if (n() === 2) stop();
});
createRoot((dispose) => {
  stop = dispose;
  createEffect(() => {
    console.log("inner", n());
    onCleanup(() => console.log("inner cleanup"));
  });
});

export function case_both_run(): void {
  setN(1);
}
export function case_disposed(): void {
  setN(2);
}
export function case_gone(): void {
  setN(3);
}
