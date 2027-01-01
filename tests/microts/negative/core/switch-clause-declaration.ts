// A clause of a `switch` uses a variable that another clause declares.
import type { i32 } from "@pocketjs/framework/solid/std";

function total(kind: i32): i32 {
  switch (kind) {
    case 0:
      let sum: i32 = 1;
      return sum;
    default:
      sum = 2; // @error MT2001 "switch"
      return 3;
  }
}

export function case_other_clause(): i32 {
  return total(1);
}
