// untrack ends with its function: reads before and after it are tracked, and a signal read both
// ways is a dependency.
import { createEffect, createSignal, untrack } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(1);
const [c, setC] = createSignal<i32>(1);

createEffect(() => {
  const before = a();
  const inner = untrack(() => b() + untrack(() => a()));
  console.log("first", before, inner, c());
});
createEffect(() => {
  console.log("second", untrack(() => b()) + b());
});

export function case_before(): void {
  setA(2);
}
export function case_inside(): void {
  setB(2);
}
export function case_after(): void {
  setC(2);
}
