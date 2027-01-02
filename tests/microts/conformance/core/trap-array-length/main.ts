// A negative length stops the program.
import type { i32 } from "@pocketjs/framework/solid/std";

const minus = (n: i32): i32 => -n;

export function case_trap_new_array(): i32 {
  return new Array<i32>(minus(1)).fill(0).length;
}
