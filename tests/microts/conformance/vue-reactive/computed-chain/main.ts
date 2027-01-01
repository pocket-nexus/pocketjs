// A chain of computed values computes each link once. The first computation starts at the reader. After
// a write the links are computed from the source to the reader.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const base = ref<i32>(1);
const first = computed(() => {
  console.log("first");
  return base.value + 1;
});
const second = computed(() => {
  console.log("second");
  return first.value * 10;
});
const third = computed(() => {
  console.log("third");
  return second.value + first.value;
});
watchEffect(() => console.log("effect", third.value));

export function case_write(): void {
  base.value = 2;
}

export function case_read_in_handler(): i32 {
  base.value = 3;
  return third.value;
}

export function case_read_of_a_middle_link(): i32 {
  base.value = 4;
  return second.value;
}
