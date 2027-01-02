// A memo that writes a signal it reads runs again until the signal keeps its value.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [index, setIndex] = createSignal<i32>(0);
const [length, setLength] = createSignal<i32>(5);
const current = createMemo(() => {
  console.log("compute", index(), length());
  if (index() >= length()) setIndex(length() - 1);
  return index();
});
createEffect(() => console.log("effect", current()));

export function case_in_range(): void {
  setIndex(4);
}
export function case_list_became_shorter(): void {
  setLength(2);
}
export function case_after(): i32[] {
  return [index(), current()];
}
export function case_read_in_the_function(): i32[] {
  setIndex(9);
  return [current(), index()];
}
