// A `watchEffect` that writes the source of a computed value it read does not run again for its own
// write, and reads the new result in the same run.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const double = computed(() => count.value * 2);
watchEffect(() => {
  const before = double.value;
  count.value += 1;
  console.log("double", before, double.value);
});

export function case_write(): i32 {
  count.value = 10;
  return double.value;
}

export function case_state(): i32 {
  return count.value;
}
