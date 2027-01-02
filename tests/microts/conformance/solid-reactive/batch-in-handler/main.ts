// A frame is a batch, so a batch inside a function delays nothing further and releases nothing.
import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(2);
const sum = createMemo(() => a() + b());
createEffect(() => console.log("sum", sum()));

// The batch returns the result of its function.
export function case_result(): i32 {
  const result = batch(() => {
    setA(10);
    setB(20);
    return sum();
  });
  console.log("after the batch");
  return result;
}

export function case_two_batches(): void {
  batch(() => {
    setA(1);
  });
  batch(() => {
    setB(1);
    batch(() => setA(5));
    console.log("after the inner batch");
  });
  console.log("end of handler");
}
