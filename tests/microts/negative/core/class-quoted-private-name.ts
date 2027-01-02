// The quoted name of a member starts like a private name.
import type { i32 } from "@pocketjs/framework/solid/std";

class Box {
  "#size": i32 = 2; // @error MT2001 "quoted name"
}

export function case_size(): i32 {
  return new Box()["#size"];
}
