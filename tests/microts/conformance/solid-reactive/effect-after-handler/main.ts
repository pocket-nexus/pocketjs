// An effect runs after the function returned, once for all writes of the frame.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
const [other, setOther] = createSignal<i32>(0);
export let seen: i32 = 0;
export let runs: i32 = 0;
export const probes = ["seen", "runs"];
createEffect(() => {
  seen = count() + other();
  runs += 1;
  console.log("effect", seen);
});

// The function reads what the last frame left in `seen`.
export function case_one_write(): i32 {
  setCount(1);
  console.log("end of handler");
  return seen;
}

export function case_many_writes(): i32 {
  setCount(2);
  setOther(20);
  setCount(3);
  setOther(30);
  return seen;
}

export function case_idle(): void {}

// The state is the value of the last write, whatever was written before it.
export function case_loop(): void {
  for (let i: i32 = 0; i < 5; i++) setCount((n) => n + 1);
}
