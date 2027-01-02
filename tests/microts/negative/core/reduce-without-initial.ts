// `reduce` starts with the first element, and throws where there is none.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_largest(): i32 {
  const values: i32[] = [3, 9, 4];
  return values.reduce((a, b) => (a > b ? a : b)); // @error MT2001 "reduce"
}
