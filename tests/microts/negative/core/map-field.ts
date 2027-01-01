// The map is a property of a parameter of a function that nothing calls.
import type { i32 } from "@pocketjs/framework/solid/std";

export function count(index: { rows: Map<string, i32> }): i32 { // @error MT1033
  return index.rows.size;
}

export function case_function_is_not_called(): i32 {
  return 1;
}
