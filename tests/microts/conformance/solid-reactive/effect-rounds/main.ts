// The writes of an effect are delivered when every effect of the round has run, once for each
// dependent.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [trigger, setTrigger] = createSignal<i32>(0);
const [x, setX] = createSignal<i32>(0);
const [y, setY] = createSignal<i32>(0);

createEffect(() => {
  const n = trigger();
  console.log("writer starts");
  setX(n);
  setY(n);
  setX(n * 2);
  console.log("writer ends");
});
createEffect(() => console.log("sum", x() + y()));
createEffect(() => console.log("last of the round", trigger()));

export function case_trigger(): void {
  setTrigger(1);
}

export function case_idle(): void {}
