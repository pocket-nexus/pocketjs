// A function without a result type calls itself, and its result is a number of no written type.
import type { i32 } from "@pocketjs/framework/solid/std";

let visits: i32 = 0;

function visit(n: i32) {
  visits++;
  const below = n > 0 ? visit(n - 1) : 0; // @error MT2009
  if (below > 5) visits = 0;
  return 1;
}

export function case_visits(): i32 {
  visit(3);
  return visits;
}
