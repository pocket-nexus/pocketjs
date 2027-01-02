// A loop that ends early depends on the signals it read until then.
import { createEffect, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(0);
const [b, setB] = createSignal<i32>(5);
const [c, setC] = createSignal<i32>(6);
const sources: Accessor<i32>[] = [a, b, c];

// The index of the first source that is not zero.
createEffect(() => {
  let found: i32 = -1;
  for (let i: i32 = 0; i < sources.length; i++) {
    if (sources[i]!() !== 0) {
      found = i;
      break;
    }
  }
  console.log("first", found);
});

export function case_after_the_end(): void {
  setC(7);
}
export function case_reaches_further(): void {
  setB(0);
}
export function case_now_read(): void {
  setC(8);
}
export function case_ends_at_the_start(): void {
  setA(1);
}
export function case_no_longer_read(): void {
  setB(1);
  setC(0);
}
