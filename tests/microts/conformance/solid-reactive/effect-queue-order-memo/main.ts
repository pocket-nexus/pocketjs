// An effect takes its place in the queue when a write marks it, also when the write reaches it
// through a memo that has not run yet. So it can be ahead of an effect created before it.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const [x, setX] = createSignal<i32>(1);
const first = createMemo(() => {
  console.log("first");
  return n() + 1;
});
const second = createMemo(() => {
  console.log("second");
  return n() + 2;
});
createEffect(() => console.log("of second", second()));
createEffect(() => console.log("of first", first()));
const fromX = createMemo(() => x() * 2);
createEffect(() => console.log("of x", fromX()));

// The order of creation is second, first. The order of the run is the order of the memos.
export function case_one_write(): void {
  setN(2);
}

// The effect behind a memo keeps the place of the first write.
export function case_two_writes(): void {
  setX(2);
  setN(3);
}
