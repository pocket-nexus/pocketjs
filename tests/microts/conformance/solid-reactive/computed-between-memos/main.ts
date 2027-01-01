// Memos and computations run in one queue. A memo created before the computation that writes its
// source runs twice, one created after it runs once; the effect sees the last value.
import { createComputed, createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [input, setInput] = createSignal<i32>(1);
const [copy, setCopy] = createSignal<i32>(1);
const early = createMemo(() => {
  console.log("early", input(), copy());
  return input() * 100 + copy();
});
createComputed(() => setCopy(input()));
const late = createMemo(() => {
  console.log("late", input(), copy());
  return input() * 100 + copy();
});
createEffect(() => console.log("effect", early(), late()));

export function case_write(): void {
  setInput(2);
}
