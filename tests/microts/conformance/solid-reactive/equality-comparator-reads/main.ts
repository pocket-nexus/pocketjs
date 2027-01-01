// A comparator may read a signal. In an effect that writes, the signal is a dependency of the
// effect. The comparator of a memo that runs at the flush adds no dependency.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [tolerance, setTolerance] = createSignal<i32>(0);
const isClose = (a: i32, b: i32): boolean => Math.abs(a - b) <= tolerance();

const [input, setInput] = createSignal<i32>(0);
const steady = createMemo(
  () => {
    console.log("compute");
    return input();
  },
  undefined,
  { equals: isClose },
);
const [target, setTarget] = createSignal<i32>(0);
const [shown, setShown] = createSignal<i32>(0, { equals: isClose });
createEffect(() => console.log("steady", steady()));
createEffect(() => {
  console.log("writer", target());
  setShown(target());
});
createEffect(() => console.log("shown", shown()));

export function case_target(): void {
  setTarget(1);
}
export function case_input(): void {
  setInput(1);
}
// The writer runs, and the memo does not.
export function case_tolerance(): void {
  setTolerance(5);
}
export function case_within_the_tolerance(): void {
  setTarget(4);
  setInput(4);
}
