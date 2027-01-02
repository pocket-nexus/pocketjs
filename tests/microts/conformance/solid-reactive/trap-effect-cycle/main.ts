// An effect whose writes never settle ends in a trap.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [running, setRunning] = createSignal(false);
const [n, setN] = createSignal<i32>(0);
createEffect(() => {
  if (running()) setN(1 - n());
});

export function case_not_running(): i32 {
  return n();
}
export function case_trap_cycle(): void {
  setRunning(true);
}
