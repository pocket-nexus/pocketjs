// An effect that corrects elements of the array it reads runs once. Effects of the same elements run
// for the corrections.
import { ref, watch, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Row {
  value: i32;
  rank: i32;
}

const rows = ref<Row[]>([
  { value: 3, rank: 0 },
  { value: -1, rank: 0 },
]);
watchEffect(() => {
  console.log("correct");
  for (const row of rows.value) if (row.value < 0) row.value = 0;
});
watchEffect(() => {
  console.log("rank");
  rows.value.forEach((row, index) => {
    row.rank = index;
  });
});
watchEffect(() => console.log("rows", rows.value.map((row) => `${row.rank}:${row.value}`).join()));
const sorted = ref<i32[]>([2, 1]);
watch(
  sorted,
  (values) => {
    console.log("sort", values.join());
    values.sort((a, b) => a - b);
  },
  { deep: true },
);

export function case_state(): i32[] {
  return rows.value.map((row) => row.value);
}

export function case_negative_value(): void {
  rows.value[0]!.value = -5;
}

export function case_append(): void {
  rows.value.push({ value: -2, rank: 0 });
}

// The callback of `watch` runs again for its own writes, which change nothing the second time.
export function case_deep_watch_sorts(): void {
  sorted.value.push(0);
}

export function case_sorted(): i32[] {
  return sorted.value.slice();
}
