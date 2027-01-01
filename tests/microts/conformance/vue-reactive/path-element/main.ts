// An effect that read one element does not run when another element is written.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const levels = ref<i32[]>([1, 2, 3]);
const index = ref<i32>(0);
watchEffect(() => console.log("element", index.value, levels.value[index.value]));

export function case_the_read_element(): void {
  levels.value[0] = 10;
}

export function case_another_element(): i32 {
  levels.value[1] = 20;
  return levels.value[1]!;
}

export function case_other_index(): void {
  index.value = 1;
}

export function case_the_element_read_before(): void {
  levels.value[0] = 0;
}

// An append does not change the elements before it.
export function case_append(): i32 {
  levels.value.push(4);
  return levels.value.length;
}
