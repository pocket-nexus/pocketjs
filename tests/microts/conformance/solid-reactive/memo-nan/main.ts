// The value of a memo is compared as the value of a signal is: a memo that stays NaN notifies.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { f64 } from "@pocketjs/framework/solid/std";

const [total, setTotal] = createSignal<f64>(0);
const [items, setItems] = createSignal<f64>(0);
const average = createMemo<f64>(() => total() / items());
createEffect(() => console.log("average", average()));

export function case_still_nan(): void {
  setItems(0);
  setTotal(NaN);
}

export function case_a_number(): void {
  setTotal(6);
  setItems(3);
}

export function case_same_quotient(): void {
  setTotal(8);
  setItems(4);
}
