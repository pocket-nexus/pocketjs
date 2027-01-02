// A memo nobody read in the function throws in the flush, before any effect runs.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
createEffect(() => console.log("effect", n()));
createMemo(() => {
  if (n() < 0) throw new Error("negative");
  return n();
});

export function case_no_throw(): void {
  setN(2);
}
export function case_trap_flush(): void {
  setN(-1);
  console.log("end of handler");
}
