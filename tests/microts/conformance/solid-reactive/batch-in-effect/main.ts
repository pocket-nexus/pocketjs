// A batch in an effect changes nothing: the writes of an effect are delivered after the round.
import { batch, createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(0);
const [x, setX] = createSignal<i32>(0);
const [y, setY] = createSignal<i32>(0);
createEffect(() => {
  const n = source();
  batch(() => {
    setX(n);
    setY(n);
  });
  console.log("after the batch");
});
createEffect(() => console.log("point", x(), y()));

export function case_source(): void {
  setSource(3);
}
