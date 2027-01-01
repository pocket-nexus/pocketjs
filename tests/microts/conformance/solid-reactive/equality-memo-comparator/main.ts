// The comparator of a memo is called after each run but the first, with the held and the new
// value.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Range {
  from: i32;
  to: i32;
}

const [start, setStart] = createSignal<i32>(0);
const [size, setSize] = createSignal<i32>(10);
const range = createMemo((): Range => ({ from: start(), to: start() + size() }), undefined, {
  equals: (a, b) => {
    console.log("compare", a.from, a.to, "with", b.from, b.to);
    return a.from === b.from && a.to === b.to;
  },
});
createEffect(() => console.log("range", range().from, range().to));

export function case_moved(): void {
  setStart(5);
}
export function case_equal_content(): i32 {
  setSize(20);
  setSize(10);
  return range().to;
}
