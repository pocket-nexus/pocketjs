// An assignment to an element at a position that can be the same one.
import type { i32 } from "@pocketjs/framework/solid/std";

const sum = (counts: (i32 | undefined)[], i: i32, j: i32): i32 => {
  if (counts[i] === undefined) return 0;
  counts[j] = undefined;
  return counts[i]; // @error MT7033
};

export function case_other_index(): i32 {
  return sum([1, 2], 0, 0);
}
