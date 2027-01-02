// Writes of one frame run a watcher once, after the function returned.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(0);
const b = ref<i32>(0);
export let sum: i32 = 0;
export let runs: i32 = 0;
export const probes = ["sum", "runs"];

watchEffect(() => {
  sum = a.value + b.value;
  runs += 1;
});
watch(a, (value, old) => console.log("a", value, old));

// The result is what the effect wrote before this frame.
export function case_two_writes_of_one_ref(): i32 {
  a.value = 1;
  a.value = 2;
  return sum;
}

export function case_writes_of_two_refs(): i32 {
  a.value = 10;
  b.value = 20;
  return sum;
}

export function case_writes_in_a_loop(): void {
  for (let i: i32 = 0; i < 100; i++) b.value += 1;
}

export function case_idle(): void {}
