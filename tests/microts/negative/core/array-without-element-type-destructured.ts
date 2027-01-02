// An empty array is taken apart, and nothing says what it holds.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_length(): i32 {
  const { length } = []; // @error MT2014
  return length;
}
