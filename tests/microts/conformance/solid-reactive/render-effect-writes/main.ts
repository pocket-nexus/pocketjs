// A render effect that writes a signal: an effect that waits in the round sees the value.
import { createEffect, createRenderEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [items, setItems] = createSignal<i32>(1);
const [height, setHeight] = createSignal<i32>(20);
createEffect(() => console.log("effect", items(), height()));
createRenderEffect<i32, i32>((runs) => {
  setHeight(items() * 20);
  console.log("render", runs);
  return runs + 1;
}, 0);

export function case_items(): i32 {
  setItems(3);
  return height();
}
export function case_height(): void {
  setHeight(1);
}
