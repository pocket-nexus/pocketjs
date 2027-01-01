// An array in a signal is replaced: the setter receives a new array built from the old one.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [items, setItems] = createSignal<i32[]>([3, 1, 2]);
createEffect(() => console.log("items", items().length, items().join(",")));

export function case_append(): i32 {
  setItems([...items(), 4]);
  return items().length;
}
export function case_append_in_an_updater(): i32[] {
  setItems((old) => [...old, 5]);
  setItems((old) => [0, ...old]);
  return items();
}
export function case_remove(): void {
  setItems((old) => old.filter((value) => value !== 4));
}
export function case_replace_one(): void {
  setItems(items().map((value, at) => (at === 1 ? value * 100 : value)));
}
export function case_with(): void {
  setItems(items().with(0, -1));
}
// The held array stays as it is: a copy is sorted.
export function case_sorted_copy(): i32[] {
  const before = items();
  setItems([...before].sort((a, b) => a - b));
  return before;
}
export function case_clear(): void {
  setItems([]);
}
