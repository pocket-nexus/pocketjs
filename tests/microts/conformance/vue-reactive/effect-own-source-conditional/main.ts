// A `watchEffect` that corrects its own source stops after one run, although the written value would
// need another correction. A `watch` callback in `watch-own-source` runs until nothing changes.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const value = ref<i32>(0);
watchEffect(() => {
  console.log("value", value.value);
  if (value.value > 10) value.value -= 10;
});

export function case_one_correction(): void {
  value.value = 15;
}

export function case_needs_three(): i32 {
  value.value = 35;
  return value.value;
}

export function case_after_it(): i32 {
  return value.value;
}
