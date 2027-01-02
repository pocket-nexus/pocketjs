// An effect may start a task. What the task reads after its first wait is no dependency of the
// effect, and what it reads before the wait is one.
import { createEffect, createSignal } from "solid-js";
import { frames, type i32 } from "@pocketjs/framework/solid/std";

const [request, setRequest] = createSignal<i32>(0);
const [before, setBefore] = createSignal<i32>(0);
const [after, setAfter] = createSignal<i32>(0);
const [result, setResult] = createSignal<i32>(0);

async function answer(id: i32): Promise<void> {
  const first = before();
  await frames(1);
  setResult(id * 100 + first + after());
}
createEffect(() => {
  const id = request();
  console.log("request", id);
  if (id > 0) answer(id);
});
createEffect(() => console.log("result", result()));

export function case_request(): void {
  setRequest(1);
}
export function case_answered(): void {}
export function case_read_after_the_wait(): void {
  setAfter(5);
}
export function case_read_before_the_wait(): void {
  setBefore(7);
}
export function case_answered_again(): i32 {
  return result();
}
