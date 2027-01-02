// A chain of effects that write is followed to its end within one frame.
import { createEffect, createSignal } from "solid-js";
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
const [steps, setSteps] = createSignal<i32>(0);
createEffect(() => {
  const value = n();
  if (value > 1) {
    setN(value % 2 === 0 ? idiv(value, 2) : value * 3 + 1);
    setSteps((count) => count + 1);
  }
});

export function case_start(): i32 {
  setN(27);
  return steps();
}
export function case_result(): i32[] {
  return [n(), steps()];
}
