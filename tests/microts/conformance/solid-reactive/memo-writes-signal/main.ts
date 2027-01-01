// A memo may write a signal. The write is delivered in the same flush, before the effects.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const [runs, setRuns] = createSignal<i32>(0);
createEffect(() => console.log("effect runs", runs()));
const square = createMemo(() => {
  setRuns((count) => count + 1);
  return n() * n();
});
createEffect(() => console.log("effect square", square()));

export function case_flush(): i32 {
  setN(2);
  return runs();
}
// A read of the memo in the function makes the write visible there.
export function case_read(): i32[] {
  setN(3);
  return [square(), runs()];
}
