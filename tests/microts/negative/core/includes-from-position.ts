// The search in an array starts at a position.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_includes(): boolean {
  const values: i32[] = [3, 9, 4];
  return values.includes(3, 1); // @error MT2001 "second argument"
}
