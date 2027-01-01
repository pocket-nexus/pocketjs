// Watchers of one ref run in the order of their creation. A run does not change the order.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
watchEffect(() => console.log("1", count.value));
watch(count, (value) => console.log("2", value));
watchEffect(() => console.log("3", count.value));
watch(
  () => count.value * 2,
  (value) => console.log("4", value),
);

export function case_first(): void {
  count.value = 1;
}

export function case_second(): void {
  count.value = 2;
}

export function case_third(): void {
  count.value = 3;
  count.value = 4;
}
