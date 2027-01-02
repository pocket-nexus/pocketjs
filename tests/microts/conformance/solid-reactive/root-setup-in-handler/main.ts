// A root created in a frame, as a component that is mounted later: its setup is part of the batch,
// so a write in it runs nothing before the flush.
import { createComputed, createEffect, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);

export function case_setup(): void {
  createRoot(() => {
    createEffect(() => console.log("effect", n()));
    createComputed(() => console.log("computed", n()));
    createRenderEffect(() => console.log("render", n()));
    setN(2);
    console.log("between");
    setN(3);
    console.log("end of setup");
  });
  console.log("end of handler");
}
export function case_write(): void {
  setN(4);
}
