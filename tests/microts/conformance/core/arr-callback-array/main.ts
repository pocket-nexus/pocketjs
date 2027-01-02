// The last parameter of a callback is the array the method runs on.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_map(): i32[] {
  return [5, 6].map((x, i, all) => x + all.length * 10 + i);
}

export function case_reduce(): i32 {
  return "a b".split(" ").reduce((sum, _word, _i, all) => sum + all.length, 0);
}
