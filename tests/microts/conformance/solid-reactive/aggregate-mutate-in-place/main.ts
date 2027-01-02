// The value of a signal is the array itself. A write into it is visible to every reader and
// notifies nobody; the setter notifies with `equals: false`, and never with the default
// comparison, because the array is the same object.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [quiet, setQuiet] = createSignal<i32[]>([1]);
const [loud, setLoud] = createSignal<i32[]>([1], { equals: false });
const loudSum = createMemo<i32>(() => loud().reduce((sum: i32, value) => sum + value, 0));
createEffect(() => console.log("quiet", quiet().join(",")));
createEffect(() => console.log("loud", loud().join(","), loudSum()));

export function case_default_comparison(): i32 {
  quiet().push(2);
  setQuiet(quiet());
  return quiet().length;
}
export function case_equals_false(): i32 {
  loud().push(2);
  setLoud(loud());
  return loudSum();
}
export function case_mutating_updater(): void {
  setLoud((list) => {
    list.push(3);
    return list;
  });
}
// Nothing tells the memo, so it keeps its value.
export function case_without_a_setter(): i32[] {
  loud().push(100);
  return [loud().length, loudSum()];
}
// The next change shows the elements that were added before.
export function case_replaced(): void {
  setQuiet([...quiet(), 3]);
}
