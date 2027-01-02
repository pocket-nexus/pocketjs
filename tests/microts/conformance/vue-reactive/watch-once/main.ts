// With `once` the watcher stops after the first call of its callback. With `immediate` that is the
// call at creation.
import { ref, watch } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watch(count, (value, old) => console.log("once", value, old), { once: true });
watch(count, (value, old) => console.log("once immediate", value, old), { once: true, immediate: true });
watch(
  () => count.value > 2,
  (value) => console.log("once above 2", value),
  { once: true },
);

// The third watcher evaluates its source and does not call back.
export function case_first_write(): void {
  count.value = 1;
}

export function case_second_write(): void {
  count.value = 3;
}

export function case_third_write(): void {
  count.value = 0;
}
