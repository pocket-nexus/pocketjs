// A dependent of two memos of one source runs once and sees both new values.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const double = createMemo(() => {
  console.log("double");
  return n() * 2;
});
const triple = createMemo(() => {
  console.log("triple");
  return n() * 3;
});
const sum = createMemo(() => {
  console.log("sum");
  return double() + triple();
});
createEffect(() => console.log("effect", sum(), sum() === n() * 5));

export function case_write(): void {
  setN(2);
}

export function case_read(): i32 {
  setN(3);
  return sum();
}

// The sum is read before one of its sources is read.
export function case_read_parts(): i32[] {
  setN(4);
  return [triple(), sum(), double()];
}
