// createComputed hands each run the result of the last one.
import { createComputed, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [position, setPosition] = createSignal<i32>(0);
const [direction, setDirection] = createSignal("none");
createComputed<i32, i32>((previous) => {
  const now = position();
  if (now !== previous) setDirection(now > previous ? "down" : "up");
  return now;
}, 0);

export function case_start(): string {
  return direction();
}
export function case_down(): void {
  setPosition(10);
}
export function case_up(): string {
  setPosition(4);
  return direction();
}
export function case_after(): string {
  return direction();
}
