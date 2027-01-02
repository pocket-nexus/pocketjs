// `fill` writes its receiver, and its argument assigns the variable the receiver came from.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_fill(): i32[] {
  let s: i32[] = [1, 2];
  return s.fill(((s = [3]), 7)); // @error MT7030 "`s`"
}
