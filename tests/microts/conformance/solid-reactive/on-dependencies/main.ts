// `on` tracks the listed accessors; what the function reads is not tracked.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(2);
const [c, setC] = createSignal<i32>(3);
const [d, setD] = createSignal<i32>(4);
const sum = createMemo(() => a() + b());

createEffect(on(a, (value) => console.log("a", value, "c", c())));
createEffect(on([b, c], ([first, second]) => console.log("b and c", first, second, "a", a())));
createEffect(on(sum, (value) => console.log("sum", value)));
createEffect(on(() => d() > 5, (large) => console.log("large", large, "a", a())));

export function case_first(): void {
  setA(10);
}
// The sum stays the same.
export function case_listed_array(): void {
  setA(9);
  setB(3);
}
export function case_second_of_the_array(): void {
  setC(4);
}
// A dependency may be any function. The effect runs when a signal the function read changed,
// also when its result is the same.
export function case_derived_dependency(): void {
  setD(5);
}
export function case_derived_dependency_changes(): void {
  setD(6);
}
