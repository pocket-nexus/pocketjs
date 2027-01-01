// A write inside untrack notifies the dependents of the signal.
import { createEffect, createSignal, untrack } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [request, setRequest] = createSignal<i32>(0);
const [log, setLog] = createSignal<i32[]>([]);

createEffect(() => {
  const value = request();
  untrack(() => setLog([...log(), value]));
});
createEffect(() => console.log("log", log().join(",")));

export function case_request(): void {
  setRequest(5);
}
export function case_cleared_by_hand(): void {
  setLog([]);
}
export function case_request_again(): i32 {
  setRequest(6);
  return log().length;
}
