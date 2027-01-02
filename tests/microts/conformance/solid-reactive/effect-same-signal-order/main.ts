// The effects of one signal run in the order of creation at the first write. Then the order
// changes on the guest: an effect that runs leaves the list of dependents, the last dependent takes
// its place, and the effect is added at the end when it reads the signal.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
createEffect(() => console.log("one", n()));
createEffect(() => console.log("two", n()));
createEffect(() => console.log("three", n()));

const [shared, setShared] = createSignal<i32>(0);
const [own, setOwn] = createSignal<i32>(0);
createEffect(() => console.log("a", shared(), own()));
createEffect(() => console.log("b", shared()));

export function case_first_write(): void {
  setN(1);
}

// @differs: the guest runs two, one, three; native order one, two, three
export function case_second_write(): void {
  setN(2);
}

export function case_one_of_two(): void {
  setOwn(1);
}

// @differs: the run of a alone put it behind b on the guest; native order a, b
export function case_both_of_two(): void {
  setShared(1);
}
