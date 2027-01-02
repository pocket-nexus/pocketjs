// The methods that change an array in place run the effects that read it, once per frame.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const list = ref<i32[]>([3, 1, 2]);
export let runs: i32 = 0;
export const probes = ["runs"];
watchEffect(() => {
  runs += 1;
  console.log("list", list.value.join());
});

export function case_push(): i32 {
  return list.value.push(5, 4);
}

export function case_pop(): i32 | undefined {
  return list.value.pop();
}

export function case_shift(): i32 | undefined {
  return list.value.shift();
}

export function case_unshift(): i32 {
  return list.value.unshift(8, 9);
}

export function case_splice(): i32[] {
  return list.value.splice(1, 2, 7);
}

export function case_sort(): void {
  list.value.sort((a, b) => a - b);
}

export function case_reverse(): void {
  list.value.reverse();
}

export function case_index(): void {
  list.value[0] = 0;
}

export function case_append_by_index(): void {
  list.value[list.value.length] = 6;
}

export function case_fill(): void {
  list.value.fill(1, 1, 3);
}

export function case_clear_by_length(): void {
  list.value.length = 0;
}
