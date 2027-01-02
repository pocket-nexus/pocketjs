// A constant with a fraction is an argument at an integer type.
import type { i32 } from "@pocketjs/framework/solid/std";

const twice = (n: i32): i32 => n * 2;

export function case_twice(): i32 {
  return twice(1.5); // @error MT2006
}
