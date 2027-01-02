// An effect that waits in the round sees what an effect before it wrote, and runs once.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(0);
const [b, setB] = createSignal<i32>(0);

createEffect(() => {
  console.log("writer", a());
  setB(a() * 10);
});
createEffect(() => console.log("reader", a(), b()));

export function case_reader_waits(): void {
  setA(1);
}

// The reader runs first, and again when the writer has written.
export function case_reader_ran(): void {
  setB(11);
  setA(2);
}
