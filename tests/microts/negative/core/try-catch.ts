// A trap cannot be caught.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_catch(): i32 {
  let value: i32 = 0;
  try { // @error MT2001 "try"
    value = 1;
  } catch {
    value = 2;
  }
  return value;
}
