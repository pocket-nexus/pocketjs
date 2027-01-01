// A method that leaves the array as it was notifies nobody.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([1, 2, 2]);
const empty = ref<i32[]>([]);
export let runs: i32 = 0;
export const probes = ["runs"];
watchEffect(() => {
  runs += 1;
  console.log("list", list.value.join(), empty.value.length);
});

export function case_same_element(): void {
  list.value[0] = 1;
}

export function case_sorted_already(): void {
  list.value.sort((a, b) => a - b);
}

export function case_splice_nothing(): i32 {
  return list.value.splice(1, 0).length;
}

export function case_splice_equal_element(): i32[] {
  return list.value.splice(1, 1, 2);
}

export function case_pop_of_an_empty_array(): boolean {
  return empty.value.pop() === undefined && empty.value.shift() === undefined;
}

export function case_same_length(): void {
  list.value.length = 3;
}

export function case_fill_equal(): void {
  list.value.fill(2, 1);
}
