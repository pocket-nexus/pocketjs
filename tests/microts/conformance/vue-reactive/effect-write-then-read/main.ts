// An effect that writes a ref and then reads it depends on it. Its own write does not run it, and a
// write from outside does.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const source = ref<i32>(1);
const copy = ref<i32>(0);
watchEffect(() => {
  copy.value = source.value;
  console.log("copy", copy.value);
});

export function case_source(): void {
  source.value = 2;
}

export function case_write_of_the_copy(): i32 {
  copy.value = 50;
  return copy.value;
}

export function case_state(): i32 {
  return copy.value;
}
