// The callee writes its parameter and returns another value.
import type { i32 } from "@pocketjs/framework/solid/std";

function takeLast(values: i32[]): i32 {
  return values.pop() ?? -1;
}

export function case_array_literal(): i32 {
  return takeLast([1, 2, 3]); // @error MT7031
}
