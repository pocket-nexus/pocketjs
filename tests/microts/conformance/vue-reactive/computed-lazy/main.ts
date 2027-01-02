// A computed value is computed at its first read, not at creation and not by a write.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const count = ref<i32>(1);
const square = computed(() => {
  console.log("compute", count.value);
  return count.value * count.value;
});

export function case_write_without_read(): void {
  count.value = 2;
}

export function case_first_read(): i32 {
  return square.value;
}

export function case_second_read(): i32 {
  return square.value + square.value;
}

export function case_writes_compute_once(): i32 {
  count.value = 3;
  count.value = 4;
  return square.value;
}

// The ref has the value it had at the last computation.
export function case_reverted_write(): i32 {
  count.value = 5;
  count.value = 4;
  return square.value;
}

export function case_never_read_again(): void {
  count.value = 6;
}
