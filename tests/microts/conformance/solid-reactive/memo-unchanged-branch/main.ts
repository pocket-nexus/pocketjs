// A reaction of two memos runs when one of them changed, and not when neither did.
import { createEffect, createMemo, createSignal } from "solid-js";
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(5);
const tens = createMemo(() => idiv(n(), 10));
const isLarge = createMemo(() => n() >= 25);
const text = createMemo(() => {
  console.log("text");
  return `${tens()} ${isLarge()}`;
});
createEffect(() => console.log("effect", text()));

export function case_neither(): void {
  setN(7);
}
export function case_one(): void {
  setN(12);
}
export function case_other(): void {
  setN(20);
  setN(24);
}
export function case_both(): void {
  setN(31);
}
export function case_back_within_a_frame(): void {
  setN(5);
  setN(33);
}
