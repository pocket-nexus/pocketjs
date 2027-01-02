// A write beyond the length would leave holes, which an array of a declared type cannot hold.
import type { i32 } from "@pocketjs/framework/solid/std";

// @differs: the guest array has a hole; native trap
export function case_one_past_the_end(): i32[] {
  const values: i32[] = [1];
  const at: i32 = 2;
  values[at] = 5;
  return values;
}

// @differs: the guest array has holes; native trap
export function case_empty_array(): string[] {
  const names: string[] = [];
  names[3] = "d";
  return names;
}

// @differs: the guest array has holes; native trap
export function case_field_in_a_function(): { cells: i32[] } {
  const put = (state: { cells: i32[] }, at: i32): void => {
    state.cells[at] = 1;
  };
  const state: { cells: i32[] } = { cells: [] };
  put(state, 0);
  put(state, 2);
  return state;
}

export function case_last_index_and_length(): i32[] {
  const values: i32[] = [1, 2];
  values[1] = 3;
  values[2] = 4;
  return values;
}
