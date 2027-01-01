// A setter calls a function argument: a function becomes the value only as the result of an updater.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

type Operation = (value: i32) => i32;
const double: Operation = (value) => value * 2;
const negate: Operation = (value) => -value;

const [operation, setOperation] = createSignal<Operation>(double);
createEffect(() => console.log("applied", operation()(21)));

export function case_replaced(): i32 {
  setOperation(() => negate);
  return operation()(5);
}

// The same function is the same value.
export function case_same_function(): i32 {
  setOperation(() => negate);
  return operation()(6);
}
