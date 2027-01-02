// A variable holds a generic function, and one call gives another type than the next.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_both(): string {
  let same = <T>(value: T): T => value; // @error MT1039
  const n: i32 = same<i32>(3);
  return same("a") + n;
}
