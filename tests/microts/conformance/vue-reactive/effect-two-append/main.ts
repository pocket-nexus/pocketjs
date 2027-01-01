// Two effects append to one array. An append is not a read of the array: neither effect runs for the
// append of the other.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const a = ref<i32>(0);
const b = ref<i32>(0);
const log = ref<string[]>([]);

watchEffect(() => {
  log.value.push(`a${a.value}`);
});
watchEffect(() => {
  log.value.push(`b${b.value}`);
});
watchEffect(() => console.log("length", log.value.length));

export function case_state(): string {
  return log.value.join();
}

export function case_write_a(): void {
  a.value = 1;
}

export function case_write_both(): void {
  b.value = 1;
  a.value = 2;
}

// The effects read `log.value`: a new array runs them.
export function case_replace_the_array(): void {
  log.value = [];
}

export function case_state_after_it(): string {
  return log.value.join();
}
