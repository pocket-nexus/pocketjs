// An effect that waits in the queue does not run when its root is disposed before the flush.
import { createEffect, createMemo, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const inner = createRoot((dispose) => {
  const double = createMemo(() => n() * 2);
  createEffect(() => console.log("inner", double()));
  return { dispose, double };
});
createEffect(() => console.log("outer", n()));

export function case_write_and_dispose(): i32 {
  setN(2);
  inner.dispose();
  return inner.double();
}
// A memo of a disposed root keeps the value of its last run.
export function case_memo_after_disposal(): i32 {
  setN(3);
  return inner.double();
}
