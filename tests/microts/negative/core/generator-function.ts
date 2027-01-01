// A generator function suspends between two values.
import type { i32 } from "@pocketjs/framework/solid/std";

function* countTo(limit: i32) { // @error MT2001 "generator"
  for (let i: i32 = 0; i < limit; i++) yield i;
}

export function case_loop_over_a_generator(): i32 {
  let sum: i32 = 0;
  for (const value of countTo(4)) sum += value;
  return sum;
}
