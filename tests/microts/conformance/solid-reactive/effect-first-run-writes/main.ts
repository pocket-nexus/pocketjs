// The first run of a module-level effect is not in a batch: each write in it runs the dependents
// before the next statement of the effect. A later run is in a batch, and its writes wait.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(1);
const [x, setX] = createSignal<i32>(0);
const [y, setY] = createSignal<i32>(0);
const sum = createMemo(() => x() + y());
createEffect(() => console.log("sum", sum()));
createEffect(() => {
  const value = source();
  setX(value);
  console.log("between");
  setY(value);
  console.log("end of effect");
});

export function case_later_run(): void {
  setSource(5);
}
