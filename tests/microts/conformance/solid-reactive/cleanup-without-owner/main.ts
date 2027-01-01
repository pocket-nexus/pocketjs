// onCleanup outside a reaction or a component registers nothing.
import { createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(0);
onCleanup(() => console.log("never, module"));

export function case_in_a_handler(): i32 {
  onCleanup(() => console.log("never, handler"));
  setN(1);
  return n();
}
export function case_idle(): void {}
