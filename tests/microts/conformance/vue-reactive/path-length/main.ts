// The length is a dependency of its own.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const values = ref<i32[]>([1, 2]);
watchEffect(() => console.log("length", values.value.length));
watchEffect(() => console.log("empty", values.value.length === 0));

export function case_write_an_element(): void {
  values.value[0] = 5;
}

export function case_append(): void {
  values.value.push(3);
}

// An equal length of another array.
export function case_replace(): void {
  values.value = [7, 8, 9];
}

export function case_splice_keeps_the_length(): i32[] {
  return values.value.splice(1, 1, 0);
}

export function case_truncate(): void {
  values.value.length = 1;
}
