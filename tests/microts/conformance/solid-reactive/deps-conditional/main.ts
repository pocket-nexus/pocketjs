// A reaction depends on what its last run read: the signal of the branch not taken does nothing.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [useA, setUseA] = createSignal(true);
const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(100);
const chosen = createMemo(() => {
  console.log("compute");
  return useA() ? a() : b();
});
createEffect(() => console.log("chosen", chosen()));

export function case_other_branch(): void {
  setB(101);
}
export function case_taken_branch(): void {
  setA(2);
}
// The branch changes and the new one reads the latest value.
export function case_switch(): i32 {
  setUseA(false);
  return chosen();
}
export function case_old_branch(): void {
  setA(3);
}
export function case_new_branch(): void {
  setB(102);
}
// Both the condition and the value of the branch that is left are written in one frame.
export function case_switch_back(): void {
  setA(4);
  setB(103);
  setUseA(true);
}
