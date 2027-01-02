// The parts of a text after a limit are dropped.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_parts(): i32 {
  return "a,b,c".split(",", 2).length; // @error MT2001 "split"
}
