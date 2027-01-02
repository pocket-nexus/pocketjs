// An array has no element at a negative index. JavaScript writes a property named "-1" instead.
import type { i32 } from "@pocketjs/framework/solid/std";

// @differs: the guest writes a property that is not an element; native trap
export function case_constant(): i32 {
  const values: i32[] = [1, 2];
  values[-1] = 5;
  return values.length;
}

// @differs: the guest writes a property that is not an element; native trap
export function case_variable(): i32 {
  const values: i32[] = [1, 2];
  let at: i32 = 1;
  while (at >= -1) {
    values[at] = at;
    at--;
  }
  return values.length;
}

// @differs: the guest writes a property that is not an element; native trap
export function case_empty_array_end(): i32 {
  const values: i32[] = [];
  values[values.length - 1] = 5;
  return values.length;
}

// @differs: the guest writes a property that is not an element; native trap
export function case_object(): i32 {
  const rows: i32[][] = [[1]];
  const at: i32 = -2;
  rows[at] = [3];
  return rows.length;
}

// A read at a negative index is absent, and does not count from the end.
export function case_read(): (i32 | undefined)[] {
  const values: i32[] = [1, 2];
  return [values[-1], values.at(-1)];
}
