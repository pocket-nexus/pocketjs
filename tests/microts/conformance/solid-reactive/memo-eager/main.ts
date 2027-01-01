// A memo runs when it is created, and again at the flush when a source changed, whether or not
// anything reads it.
import { createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
console.log("before");
const double = createMemo(() => {
  console.log("compute", count());
  return count() * 2;
});
console.log("after");

export function case_not_read(): void {
  setCount(2);
  console.log("end of handler");
}

export function case_idle(): void {}

export function case_read(): i32 {
  return double();
}
