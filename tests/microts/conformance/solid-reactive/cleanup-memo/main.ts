// Memos, computations and render effects call their cleanups too, when they run again.
import { createComputed, createMemo, createRenderEffect, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const [m, setM] = createSignal<i32>(1);
const double = createMemo(() => {
  const value = n();
  onCleanup(() => console.log("memo cleanup", value));
  return value * 2;
});
createComputed(() => {
  const value = m();
  onCleanup(() => console.log("computed cleanup", value));
});
createRenderEffect(() => {
  const value = m();
  onCleanup(() => console.log("render cleanup", value));
});

// The read runs the memo, and with it the cleanup.
export function case_read(): i32 {
  setN(2);
  const value = double();
  console.log("end of handler");
  return value;
}
export function case_flush(): void {
  setM(2);
  console.log("end of handler");
}
