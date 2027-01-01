// The type any is the element type of a parameter.
import type { i32 } from "@pocketjs/framework/solid/std";

function count(values: any[]): i32 { // @error MT1031
  return values.length;
}

export function case_parameter(): i32 {
  return count([1, 2]);
}
