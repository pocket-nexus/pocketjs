// A module-level effect that writes the signal it read runs again inside the setter during its
// first run, because no batch is open. In a later run the write waits for the end of the run.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [left, setLeft] = createSignal<i32>(2);
createEffect(() => {
  const value = left();
  console.log("start", value);
  if (value > 0) setLeft(value - 1);
  console.log("end", value);
});

export function case_later_runs(): void {
  setLeft(2);
}
