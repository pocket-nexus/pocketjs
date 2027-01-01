// A function that throws after a write: the effects of the write do not run in that frame.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
createEffect(() => console.log("effect", n()));

export function case_no_throw(): void {
  setN(1);
}
export function case_trap_after_write(): void {
  setN(2);
  throw new Error("in handler");
}
