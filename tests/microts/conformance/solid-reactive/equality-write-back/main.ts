// The comparison is made at each write. A value that goes away and comes back within a frame
// has notified, and the effect runs with the value it had before.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
const [source, setSource] = createSignal<i32>(1);
const doubled = createMemo(() => {
  console.log("compute", source());
  return source() * 2;
});

createEffect(() => console.log("count", count()));
createEffect(() => console.log("doubled", doubled()));

export function case_written_back(): void {
  setCount(2);
  setCount(1);
}

// The memo runs again and yields the same value, so its dependents do not run.
export function case_behind_a_memo(): void {
  setSource(2);
  setSource(1);
}

// A read between the writes brings the memo to 4 and then back to 2: both changes notify.
export function case_behind_a_memo_that_was_read(): i32 {
  setSource(2);
  const between = doubled();
  setSource(1);
  return between;
}
