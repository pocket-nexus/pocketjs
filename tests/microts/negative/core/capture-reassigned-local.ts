// A stored closure captured a variable that is assigned afterwards.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_assigned_after_the_capture(): i32 {
  const readers: (() => i32)[] = [];
  let count: i32 = 0;
  readers.push(() => count); // @error MT7010
  count = 5;
  return readers[0]!();
}
