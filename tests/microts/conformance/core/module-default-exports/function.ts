// One function is the default export and an export with a name.
import type { i32 } from "@pocketjs/framework/solid/std";

export const step: i32 = 100;

export function named(n: i32): i32 {
  return n + step;
}

export default named;
