// An effect that writes a signal it reads runs again until the signal keeps its value.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [volume, setVolume] = createSignal<i32>(5);
const [countdown, setCountdown] = createSignal<i32>(0);

createEffect(() => {
  console.log("volume", volume());
  if (volume() > 10) setVolume(10);
});
createEffect(() => {
  const left = countdown();
  console.log("left", left);
  if (left > 0) setCountdown(left - 1);
});

export function case_in_range(): void {
  setVolume(7);
}
export function case_clamped(): void {
  setVolume(25);
}
export function case_clamped_value(): i32 {
  return volume();
}
export function case_counts_down(): void {
  setCountdown(3);
}

// An updater does not read the signal as a dependency.
export function case_updater(): i32 {
  setVolume((value) => value + 1);
  return volume();
}
