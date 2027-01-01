// Two effects write each other's source. They run in turns until no value changes.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const start = ref<i32>(10);
const next = ref<i32>(0);

watchEffect(() => {
  console.log("start", start.value);
  next.value = start.value + 1;
});
watchEffect(() => {
  console.log("next", next.value);
  start.value = Math.min(next.value, 10);
});

export function case_settled(): i32[] {
  return [start.value, next.value];
}

export function case_climb(): void {
  start.value = 7;
}

export function case_state(): i32[] {
  return [start.value, next.value];
}
