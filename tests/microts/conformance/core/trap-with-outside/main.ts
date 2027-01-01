// `with` outside the array is an error in JavaScript too; a negative index counts from the end.
import type { i32 } from "@pocketjs/framework/solid/std";

const values: i32[] = [1, 2, 3];
const rows: i32[][] = [[1], [2]];

export function case_trap_at_the_length(): i32[] {
  return values.with(values.length, 4);
}

export function case_trap_beyond_the_length(): i32[] {
  return values.with(50, 4);
}

export function case_trap_before_the_start(): i32[] {
  return values.with(-4, 0);
}

export function case_trap_empty(): i32[] {
  const none: i32[] = [];
  return none.with(0, 1);
}

export function case_trap_array_elements(): i32[][] {
  return rows.with(2, [3]);
}

export function case_first_from_the_end(): i32[] {
  return values.with(-3, 9);
}

export function case_source_is_unchanged(): i32[] {
  return [...values, rows.length];
}
