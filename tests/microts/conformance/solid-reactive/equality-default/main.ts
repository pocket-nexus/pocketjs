// A write of the value the signal holds notifies nothing.
import { createEffect, createSignal } from "solid-js";
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
const [text, setText] = createSignal("abc");
const [ratio, setRatio] = createSignal<f64>(0);
const [mode, setMode] = createSignal<"list" | "grid">("list");

createEffect(() => console.log("count", count()));
createEffect(() => console.log("text", text()));
createEffect(() => console.log("ratio", ratio()));
createEffect(() => console.log("mode", mode()));

export function case_same_number(): i32 {
  return setCount(1);
}

// Text is compared by content.
export function case_same_text(): void {
  setText("ab" + String.fromCharCode(99));
}

export function case_same_literal(): void {
  setMode("list");
}

// NaN is not equal to itself: each write of it notifies.
export function case_nan(): void {
  setRatio(NaN);
}
export function case_nan_again(): void {
  setRatio(NaN);
}

export function case_zero(): void {
  setRatio(0);
}

// The comparison is ===, so -0 is equal to 0 and is not stored.
export function case_negative_zero(): f64 {
  setRatio(-0);
  return 1 / ratio();
}

export function case_changed(): void {
  setCount(2);
  setText("abcd");
  setMode("grid");
}
