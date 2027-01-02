// A field initialiser passes the object to a function, and a later field has no value yet.
import type { i32 } from "@pocketjs/framework/solid/std";

const area = (box: Box): i32 => box.width * 2;

class Box {
  readonly size: i32 = area(this); // @error MT2011
  width: i32 = 4;
}

export function case_size(): i32 {
  return new Box().size;
}
