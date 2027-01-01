// In an effect, the value an updater receives is no dependency. A signal the updater reads is one.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [event, setEvent] = createSignal<i32>(0);
const [step, setStep] = createSignal<i32>(1);
const [total, setTotal] = createSignal<i32>(0);

createEffect(() => {
  console.log("event", event());
  setTotal((value) => value + step());
});

export function case_event(): void {
  setEvent(1);
}
export function case_total_written(): i32 {
  return setTotal(50);
}
export function case_step_written(): void {
  setStep(10);
}
export function case_total(): i32 {
  return total();
}
