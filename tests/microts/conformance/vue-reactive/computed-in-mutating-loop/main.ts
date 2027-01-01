// A computed value read between the writes of a loop or of a called function sees each write.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Cell {
  value: i32;
}

const cells = ref<Cell[]>([{ value: 1 }, { value: 2 }, { value: 3 }]);
const sum = computed(() => cells.value.reduce((total, cell) => total + cell.value, 0));

export function case_for_of(): i32[] {
  const sums: i32[] = [];
  for (const cell of cells.value) {
    cell.value += 10;
    sums.push(sum.value);
  }
  return sums;
}

function raise(cell: Cell): i32 {
  cell.value += 100;
  return sum.value;
}

export function case_parameter(): i32[] {
  return [raise(cells.value[0]!), raise(cells.value[1]!)];
}

export function case_for_each(): i32[] {
  const sums: i32[] = [];
  cells.value.forEach((cell) => {
    cell.value = 0;
    sums.push(sum.value);
  });
  return sums;
}
