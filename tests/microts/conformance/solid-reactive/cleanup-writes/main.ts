// A cleanup may write a signal. The run that follows it in the same flush sees the value.
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [key, setKey] = createSignal<i32>(1);
const [closed, setClosed] = createSignal<i32>(0);
createEffect(() => console.log("closed", closed()));
createEffect(() => {
  const id = key();
  onCleanup(() => setClosed((n) => n + 1));
  console.log("key", id, "closed", closed());
});

export function case_key(): i32 {
  setKey(2);
  return closed();
}
export function case_after(): i32 {
  return closed();
}
