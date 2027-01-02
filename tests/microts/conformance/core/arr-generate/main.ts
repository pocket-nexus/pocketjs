import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_indices(): i32[] {
  return Array.from({ length: 5 }, (_, index) => index);
}

export function case_computed(): i32[] {
  const count: i32 = 4;
  return Array.from({ length: count + 1 }, (_, index) => index * index);
}

export function case_empty(): i32 {
  const values: i32[] = Array.from({ length: 0 }, (_, index) => index);
  return values.length;
}

export function case_strings(): string[] {
  return Array.from({ length: 3 }, (_, index) => `row ${index}`);
}

export function case_floats(): f64[] {
  return Array.from({ length: 5 }, (_, index) => index / 4);
}

export function case_grid(): i32[][] {
  return Array.from({ length: 2 }, (_, y) => Array.from({ length: 3 }, (_, x) => y * 3 + x));
}

export function case_rows_are_independent(): i32[][] {
  const grid: i32[][] = Array.from({ length: 2 }, () => [0, 0]);
  grid[0]![1] = 7;
  return grid;
}
