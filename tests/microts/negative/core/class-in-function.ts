// A function declares a class.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_size(): i32 {
  class Box { // @error MT2001 "class"
    size: i32 = 2;
  }
  return new Box().size;
}
