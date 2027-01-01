// The callback receives the new value and the value of the last run, not the values in between.
import { computed, ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const label = computed(() => `#${count.value}`);
watch(count, (value, old) => console.log("ref", value, old, value - old));
watch(label, (value, old) => console.log("computed", value, old));
watch(
  () => count.value * 10,
  (value, old) => console.log("getter", value, old),
);
watch(count, (value) => console.log("one parameter", value));
watch(count, () => console.log("no parameter"));

export function case_one_write(): void {
  count.value = 1;
}

export function case_three_writes(): void {
  count.value = 2;
  count.value = 3;
  count.value = 4;
}
