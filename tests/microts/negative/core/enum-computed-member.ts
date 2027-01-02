// A member of an enumeration is the result of a call.
import type { i32 } from "@pocketjs/framework/solid/std";

const width = (): i32 => 4;

enum Size {
  Small = 1,
  Wide = width(),
}

export function case_small(): boolean {
  return Size.Small > 0; // @error MT1044
}
