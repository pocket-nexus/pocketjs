// The frame loop of Vue has no limit on the rounds of one flush.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
export let runs: i32 = 0;
export const probes = ["runs"];
watch(count, (value) => {
  runs += 1;
  if (value < 800) count.value = value + 1;
});

export function case_start(): void {
  count.value = 1;
}

export function case_state(): i32 {
  return count.value;
}
