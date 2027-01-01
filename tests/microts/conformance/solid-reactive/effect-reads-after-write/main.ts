// An effect sees its own writes, and a memo it reads after a write is up to date.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [request, setRequest] = createSignal<i32>(0);
const [stored, setStored] = createSignal<i32>(0);
const doubled = createMemo(() => stored() * 2);

createEffect(() => {
  const value = request();
  const before = doubled();
  setStored(value);
  console.log("effect", value, before, stored(), doubled());
});

export function case_request(): void {
  setRequest(4);
}

export function case_stored_outside(): void {
  setStored(1);
}
