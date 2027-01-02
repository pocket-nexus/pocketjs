// Two effects that write the source of each other stop when a write changes nothing.
import { createEffect, createSignal } from "solid-js";
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

const [width, setWidth] = createSignal<i32>(10);
const [area, setArea] = createSignal<i32>(20);

createEffect(() => {
  console.log("width", width());
  setArea(width() * 2);
});
createEffect(() => {
  console.log("area", area());
  setWidth(idiv(area(), 2));
});

export function case_width(): void {
  setWidth(4);
}
export function case_area(): void {
  setArea(31);
}
export function case_settled(): i32[] {
  return [width(), area()];
}
