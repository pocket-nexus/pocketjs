// A `watchEffect` that writes what it reads does not run again for its own write.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const step = ref<i32>(1);
export let runs: i32 = 0;
export const probes = ["runs"];

watchEffect(() => {
  runs += 1;
  count.value += step.value;
  console.log("count", count.value);
});

export function case_after_creation(): i32 {
  return count.value;
}

// A write from outside runs the effect, which writes again.
export function case_write_from_outside(): i32 {
  count.value = 10;
  return count.value;
}

export function case_write_of_the_other_source(): void {
  step.value = 5;
}

export function case_state_after_it(): i32 {
  return count.value;
}
