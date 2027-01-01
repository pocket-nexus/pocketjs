// Operators that stop early read fewer signals, and so the reaction has fewer dependencies.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [ready, setReady] = createSignal(false);
const [count, setCount] = createSignal<i32>(0);
const [selected, setSelected] = createSignal<i32 | undefined>(undefined);
const [fallback, setFallback] = createSignal<i32>(7);

createEffect(() => console.log("and", ready() && count() > 0));
createEffect(() => console.log("nullish", selected() ?? fallback()));
createEffect(() => {
  if (!ready()) return;
  console.log("early return", count());
});

export function case_count_while_not_ready(): void {
  setCount(1);
}
export function case_ready(): void {
  setReady(true);
}
export function case_fallback_used(): void {
  setFallback(8);
}
export function case_selected(): void {
  setSelected(0);
}
export function case_fallback_not_used(): void {
  setFallback(9);
}
export function case_not_ready(): void {
  setReady(false);
}
export function case_count_again(): void {
  setCount(2);
}
