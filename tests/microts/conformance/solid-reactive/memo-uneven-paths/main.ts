// A source reaches a reaction on a short and on a long path: the reaction runs once, with
// values of one moment.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
const a = createMemo(() => n() + 1);
const b = createMemo(() => a() + 1);
const c = createMemo(() => b() + 1);
const check = createMemo(() => {
  console.log("check", n(), c());
  return c() - n();
});
createEffect(() => console.log("effect", n(), c(), check()));

export function case_write(): void {
  setN(10);
}

export function case_two_writes(): i32 {
  setN(20);
  setN(30);
  return check();
}
