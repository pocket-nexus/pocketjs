// Two memos that can read each other, one direction at a time.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [metric, setMetric] = createSignal(true);
const [typed, setTyped] = createSignal<i32>(10);
// `meters` is used by the function below before it is created, in the branch that is not taken.
let meters: Accessor<i32> = typed;
const feet = createMemo((): i32 => {
  console.log("feet");
  return metric() ? meters() * 3 : typed();
});
meters = createMemo((): i32 => {
  console.log("meters");
  return metric() ? typed() : feet() * 2;
});
createEffect(() => console.log("effect", feet(), meters()));

export function case_typed(): i32 {
  setTyped(20);
  return feet();
}
export function case_other_direction(): i32[] {
  setMetric(false);
  return [feet(), meters()];
}
export function case_typed_again(): void {
  setTyped(30);
}
export function case_back(): i32[] {
  setMetric(true);
  setTyped(1);
  return [meters(), feet()];
}
