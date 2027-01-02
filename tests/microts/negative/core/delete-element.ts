// `delete` of an array element leaves a hole.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_element(): i32[] {
  const xs: i32[] = [1, 2];
  delete xs[0]; // @error MT2001 "delete"
  return xs;
}
