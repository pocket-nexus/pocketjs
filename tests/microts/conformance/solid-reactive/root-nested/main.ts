// A root inside a root is not disposed with it.
import { createEffect, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
const stops = createRoot((stopOuter) => {
  createEffect(() => console.log("outer", n()));
  const stopInner = createRoot((dispose) => {
    createEffect(() => console.log("inner", n()));
    console.log("end of the inner setup");
    return dispose;
  });
  console.log("end of the outer setup");
  return { stopOuter, stopInner };
});

export function case_dispose_outer(): void {
  stops.stopOuter();
  setN(1);
}
export function case_dispose_inner(): void {
  stops.stopInner();
  setN(2);
}
