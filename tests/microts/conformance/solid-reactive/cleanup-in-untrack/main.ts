// A cleanup registered inside untrack, batch or the function of `on` belongs to the run around it.
import { batch, createEffect, createSignal, on, onCleanup, untrack } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(1);
createEffect(() => {
  const value = a();
  untrack(() => onCleanup(() => console.log("registered in untrack", value)));
  batch(() => onCleanup(() => console.log("registered in batch", value)));
});
createEffect(
  on(b, (value) => {
    console.log("on", value);
    onCleanup(() => console.log("registered in on", value));
  }),
);

export function case_untrack_and_batch(): void {
  setA(2);
}
export function case_on(): void {
  setB(2);
}
