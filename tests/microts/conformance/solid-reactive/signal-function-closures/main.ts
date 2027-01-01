// A function value is compared by identity: each evaluation of a function expression is another
// value, also when the code and the captured values are the same.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

type Scale = (value: i32) => i32;
const times =
  (factor: i32): Scale =>
  (value) =>
    value * factor;

const [scale, setScale] = createSignal<Scale>(times(1));
createEffect(() => console.log("scaled", scale()(10)));

export function case_other_capture(): void {
  setScale(() => times(2));
}
export function case_equal_capture(): void {
  setScale(() => times(2));
}
export function case_same_value(): void {
  setScale(() => scale());
}
