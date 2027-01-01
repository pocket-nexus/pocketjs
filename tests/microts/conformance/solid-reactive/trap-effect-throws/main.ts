// An exception in an effect ends the frame after the function returned. The effects that ran
// before it keep what they did.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
createEffect(() => console.log("first", n()));
createEffect(() => {
  console.log("second", n());
  if (n() === 2) throw new Error("two");
});

export function case_no_throw(): void {
  setN(1);
}
export function case_trap_effect(): i32 {
  setN(2);
  console.log("end of handler");
  return n();
}
