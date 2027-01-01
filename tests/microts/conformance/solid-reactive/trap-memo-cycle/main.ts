// Two memos that write the source of each other and never settle end in a trap.
import { createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [running, setRunning] = createSignal(false);
const [a, setA] = createSignal<i32>(0);
const [b, setB] = createSignal<i32>(0);
createMemo(() => {
  if (running()) setB(1 - a());
});
createMemo(() => {
  if (running()) setA(b());
});

export function case_not_running(): i32[] {
  return [a(), b()];
}
export function case_trap_cycle(): void {
  setRunning(true);
}
