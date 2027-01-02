// The type of a rest parameter is a type parameter: each call would have a tuple type of its own.
import type { i32 } from "@pocketjs/framework/solid/std";

const size = <T extends readonly i32[]>(...xs: T): i32 => xs.length; // @error MT2001 "a rest parameter"

export function case_three(): i32 {
  return size(1, 2, 3);
}

export function case_two(): i32 {
  return size(1, 2);
}
