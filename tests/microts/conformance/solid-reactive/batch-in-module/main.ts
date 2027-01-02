// While a module loads there is no frame: the outermost batch decides when effects run.
import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(0);
const [b, setB] = createSignal<i32>(0);
const sum = createMemo(() => {
  console.log("compute");
  return a() + b();
});
createEffect(() => console.log("effect", sum()));

const inside = batch(() => {
  setA(1);
  setB(2);
  // A read in the batch brings the memo up to date; the effect still waits.
  const value = sum();
  batch(() => setB(3));
  console.log("after the inner batch");
  return value;
});
console.log("result", inside);

export function case_state(): i32 {
  return sum();
}
