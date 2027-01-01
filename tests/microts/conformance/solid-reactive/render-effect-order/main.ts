// createRenderEffect runs before the effects of the round, also when it was created or reached
// after them.
import { createEffect, createMemo, createRenderEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
const [m, setM] = createSignal<i32>(0);
const double = createMemo(() => {
  console.log("memo");
  return m() * 2;
});
createEffect(() => console.log("effect", n()));
createRenderEffect(() => console.log("render", double()));

export function case_same_frame(): void {
  setN(1);
  setM(1);
}
export function case_render_only(): void {
  setM(2);
}
