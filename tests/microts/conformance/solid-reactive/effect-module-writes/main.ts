// A write while a module loads is not part of a frame: each one runs its dependents at once.
import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
const [step, setStep] = createSignal<i32>(1);
const product = createMemo(() => {
  console.log("compute");
  return count() * step();
});
createEffect(() => console.log("product", product()));

setCount(2);
console.log("after the first write");
setStep(5);
console.log("after the second write");

// A batch delays them to its end.
batch(() => {
  setCount(3);
  setStep(7);
  console.log("end of the batch");
});
console.log("after the batch");

export function case_state(): i32 {
  return product();
}
