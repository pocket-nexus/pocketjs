// The default of a parameter is a call of the function.
import type { i32 } from "@pocketjs/framework/solid/std";

function next(n = next(1)): i32 { // @error MT2009
  return 1;
}

export function case_next(): i32 {
  return next();
}
