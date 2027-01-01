// Two effects of one signal run in the order of creation at every write.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
export let order = "";
export const probes = ["order"];
createEffect(() => {
  order += `a${n()} `;
});
createEffect(() => {
  order += `b${n()} `;
});

export function case_1(): void {
  setN(1);
}
export function case_2(): void {
  setN(2);
}
export function case_3(): void {
  setN(3);
}
