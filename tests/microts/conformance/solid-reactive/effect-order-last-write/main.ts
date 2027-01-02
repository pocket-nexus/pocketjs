// Two effects write one signal: the effect that runs last decides the value, and its dependents
// run once.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [width, setWidth] = createSignal<i32>(1);
const [height, setHeight] = createSignal<i32>(1);
const [changed, setChanged] = createSignal("");
createEffect(() => setChanged(`width ${width()}`));
createEffect(() => setChanged(`height ${height()}`));
createEffect(() => console.log("changed", changed()));

export function case_width_first(): void {
  setWidth(2);
  setHeight(2);
}
export function case_height_first(): void {
  setHeight(3);
  setWidth(3);
}
