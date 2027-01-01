// An object literal has data properties only; a class can have accessors.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_getter(): i32 {
  const box = {
    width: 3,
    get area(): i32 { // @error MT2001 "get"
      return 9;
    },
  };
  return box.width;
}
