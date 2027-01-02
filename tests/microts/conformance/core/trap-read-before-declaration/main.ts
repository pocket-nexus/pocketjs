// A variable is read before its declaration ran.
import type { i32 } from "@pocketjs/framework/solid/std";

// @differs: the guest throws a ReferenceError; native value 0
export function case_trap_read(): i32 {
  const get = (): i32 => base;
  const r = get();
  const base: i32 = 4;
  return r;
}
