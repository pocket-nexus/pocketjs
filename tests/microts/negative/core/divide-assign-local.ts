// The quotient of two integers is a float, so an integer variable cannot take it.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_variable(): i32 {
  let size: i32 = 9;
  size /= 2; // @error MT2003
  return size;
}
