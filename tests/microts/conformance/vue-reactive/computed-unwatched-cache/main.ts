// A computed value without dependents keeps its cache between frames and computes only when a ref it
// read has changed.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const used = ref<i32>(1);
const unused = ref<i32>(1);
export let computations: i32 = 0;
export const probes = ["computations"];
const plusOne = computed(() => {
  computations += 1;
  return used.value + 1;
});

export function case_read(): i32 {
  return plusOne.value;
}

export function case_read_in_the_next_frame(): i32 {
  return plusOne.value;
}

export function case_write_of_another_ref(): i32 {
  unused.value = 2;
  return plusOne.value;
}

export function case_write_of_its_ref(): i32 {
  used.value = 2;
  return plusOne.value;
}
