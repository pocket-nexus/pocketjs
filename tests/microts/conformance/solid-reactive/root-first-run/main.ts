// In a root, as in the setup of a component, an effect waits for the end of the setup. Memos,
// computations and render effects run where they are created.
import { createComputed, createEffect, createMemo, createRenderEffect, createRoot, createSignal, onMount } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
createRoot(() => {
  createEffect(() => console.log("effect", n()));
  onMount(() => console.log("mount", n()));
  createEffect(() => console.log("second effect", n()));
  createMemo(() => console.log("memo", n()));
  createComputed(() => console.log("computed", n()));
  createRenderEffect(() => console.log("render", n()));
  console.log("end of setup");
});
console.log("after the root");

export function case_write(): void {
  setN(2);
}
