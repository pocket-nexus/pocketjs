// An exception in a memo leaves through the read that ran it.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const checked = createMemo(() => {
  console.log("compute", n());
  if (n() < 0) throw new Error("negative");
  return n();
});
createEffect(() => console.log("effect", checked()));

export function case_no_throw(): i32 {
  setN(2);
  return checked();
}
export function case_trap_read(): i32 {
  setN(-1);
  const value = checked();
  console.log("not reached");
  return value;
}
