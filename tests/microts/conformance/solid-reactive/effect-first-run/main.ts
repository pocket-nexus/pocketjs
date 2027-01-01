// An effect created while a module loads runs at once, before the next statement of the module.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
export let seen: i32 = 0;
export const probes = ["seen"];

console.log("one");
createEffect(() => {
  seen = count();
  console.log("effect", seen);
});
console.log("two, seen", seen);
const double = createMemo(() => count() * 2);
createEffect(() => console.log("double", double()));
console.log("three");

export function case_write(): void {
  setCount(2);
}
