// Two effects of one round write the two sources of a memo. The memo runs once, after the round.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [input, setInput] = createSignal<i32>(0);
const [x, setX] = createSignal<i32>(0);
const [y, setY] = createSignal<i32>(0);
createEffect(() => {
  setX(input());
});
createEffect(() => {
  setY(input());
});
const sum = createMemo(() => {
  console.log("sum");
  return x() + y();
});
createEffect(() => console.log("effect", sum()));

export function case_input(): void {
  setInput(1);
}
