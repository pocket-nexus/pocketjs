// The function of `on` receives the input, the input of the last run, and its own last result.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [page, setPage] = createSignal<i32>(1);
const [size, setSize] = createSignal<i32>(10);

createEffect(
  on(page, (next, previous) => {
    console.log("page", previous === undefined ? "none" : `${previous}`, "to", next);
  }),
);
createEffect(
  on([page, size], ([p, s], previous) => {
    console.log("both", previous === undefined ? "none" : `${previous[0]}:${previous[1]}`, "to", `${p}:${s}`);
  }),
);
const travelled = createMemo<i32>(
  on(page, (next, previous, total: i32 | undefined) => (total ?? 0) + Math.abs(next - (previous ?? next))),
);

export function case_page(): i32 {
  setPage(4);
  return travelled();
}
export function case_size(): i32 {
  setSize(20);
  return travelled();
}
// The previous input is the one of the last run, not of the last write.
export function case_two_writes(): i32 {
  setPage(100);
  setPage(2);
  return travelled();
}
