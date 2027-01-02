// A grid: an array of arrays in a ref.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

const grid = ref<i32[][]>([
  [0, 0],
  [0, 0],
]);
watchEffect(() => console.log("row 0", grid.value[0]!.join()));
watchEffect(() => console.log("sum", grid.value.reduce((sum, row) => sum + row.reduce((part, cell) => part + cell, 0), 0)));

export function case_write_row_1(): void {
  grid.value[1]![0] = 5;
}

export function case_write_row_0(): void {
  grid.value[0]![1] = 2;
}

export function case_replace_a_row(): void {
  grid.value[1] = [1, 1];
}

export function case_add_a_row(): void {
  grid.value.push([9, 9]);
}

export function case_rebuild(): void {
  grid.value = grid.value.map((row) => row.map((cell) => cell + 1));
}
