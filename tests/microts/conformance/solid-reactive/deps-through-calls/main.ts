// A read is tracked wherever it happens during the run: in helpers, callbacks and methods.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [factor, setFactor] = createSignal<i32>(2);
const [limit, setLimit] = createSignal<i32>(10);
const [unit, setUnit] = createSignal("px");

const scale = (value: i32): i32 => value * factor();
const clamp = (value: i32): i32 => (value > limit() ? limit() : value);
const format = {
  text: (value: i32): string => `${value}${unit()}`,
};

const sizes = createMemo(() => [1, 4, 9].map((value: i32) => clamp(scale(value))));
createEffect(() => console.log(sizes().map((size) => format.text(size)).join(" ")));

export function case_factor(): void {
  setFactor(3);
}
export function case_limit(): void {
  setLimit(20);
}
export function case_unit(): void {
  setUnit("%");
}
