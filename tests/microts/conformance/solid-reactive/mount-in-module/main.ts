// onMount at module level calls its function at once, and the function tracks nothing.
import { createEffect, createSignal, onMount } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [n, setN] = createSignal<i32>(1);
createEffect(() => console.log("effect", n()));
onMount(() => console.log("mount", n()));
console.log("end of module");

export function case_write(): void {
  setN(3);
}
