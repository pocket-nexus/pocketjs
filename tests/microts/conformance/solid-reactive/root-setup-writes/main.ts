// A write during the setup of a root runs the memos and computations at once, and a render
// effect or an effect once at the end of the setup.
import { createComputed, createEffect, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
createRoot(() => {
  createEffect(() => console.log("effect", n()));
  createComputed(() => console.log("computed", n()));
  createRenderEffect(() => console.log("render", n()));
  setN(2);
  console.log("between");
  setN(3);
  console.log("end of setup");
});

export function case_write(): void {
  setN(4);
}
