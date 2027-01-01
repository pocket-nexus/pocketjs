// The first run of an effect of a root is in the flush at the end of the setup. Its writes wait
// for the end of the round, unlike those of an effect at module level.
import { createEffect, createMemo, createRoot, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(1);
const [x, setX] = createSignal<i32>(0);
const [y, setY] = createSignal<i32>(0);
createRoot(() => {
  const sum = createMemo(() => x() + y());
  createEffect(() => console.log("sum", sum()));
  createEffect(() => {
    const value = source();
    setX(value);
    console.log("between");
    setY(value);
    console.log("end of effect");
  });
});

export function case_later_run(): void {
  setSource(5);
}
