// A write queues the dependents of a computed value at the place where the computed value was first
// read: depth first, not in the order of creation.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(0);
const double = computed(() => count.value * 2);
watchEffect(() => console.log("1 double", double.value));
watchEffect(() => console.log("2 count", count.value));
watchEffect(() => console.log("3 double", double.value));
watchEffect(() => console.log("4 count", count.value));

export function case_write(): void {
  count.value = 1;
}

export function case_write_again(): void {
  count.value = 2;
}
