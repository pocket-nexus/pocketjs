// The last element of a tuple is optional.
import type { i32 } from "@pocketjs/framework/solid/std";

const sum = (pair: [i32, i32?]): i32 => pair[0] + (pair[1] ?? 0); // @error MT1041

export function case_sum(): i32 {
  return sum([1]) + sum([1, 2]);
}
