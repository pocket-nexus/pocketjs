// Two effects of one signal write a third one, so their order decides the value it keeps. After
// one of them ran alone, the order on the guest is no longer the order of creation.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [shared, setShared] = createSignal<i32>(0);
const [own, setOwn] = createSignal<i32>(0);
const [winner, setWinner] = createSignal("");
export let shown = "";
export const probes = ["shown"];
createEffect(() => setWinner(`first ${shared() + own()}`));
createEffect(() => setWinner(`second ${shared()}`));
createEffect(() => {
  shown = winner();
});

export function case_order_of_creation(): void {
  setShared(1);
}
export function case_one_alone(): void {
  setOwn(1);
}
// @differs: the guest runs the second effect first and keeps "first 3"; native value "second 2"
export function case_both(): void {
  setShared(2);
}
