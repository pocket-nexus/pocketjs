// Nothing says what an empty array holds.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_length(): i32 {
  const values = []; // @error MT2014
  return values.length;
}
