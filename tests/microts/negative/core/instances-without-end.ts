// A generic function calls itself with an array of its type argument.
import type { i32 } from "@pocketjs/framework/solid/std";

const depth = <T>(value: T, levels: i32): i32 => (levels === 0 ? 0 : 1 + depth([value], levels - 1)); // @error MT7040

export function case_depth(): i32 {
  return depth("a", 3);
}
