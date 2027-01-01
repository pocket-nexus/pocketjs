// Two computed values of one ref meet in an effect. It runs once and sees both new values.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const n = ref<i32>(1);
const next = computed(() => n.value + 1);
const previous = computed(() => n.value - 1);
const difference = computed(() => next.value - previous.value);
export let runs: i32 = 0;
export const probes = ["runs"];

watchEffect(() => {
  runs += 1;
  console.log("effect", previous.value, n.value, next.value, next.value - previous.value === 2);
});
watchEffect(() => console.log("difference", difference.value));

export function case_write(): void {
  n.value = 5;
}

// The difference is 2 for every value: its effect does not run.
export function case_read_in_handler(): i32[] {
  n.value = 10;
  return [previous.value, n.value, next.value, difference.value];
}
