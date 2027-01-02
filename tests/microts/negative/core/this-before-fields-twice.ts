// One initialiser uses the object twice before a later field has a value.
import type { i32 } from "@pocketjs/framework/solid/std";

const area = (box: Box): i32 => box.width * 2;

class Box {
  readonly size: i32 = area(this) + area(this); // @error MT2011
  width: i32 = 4;
}

export function case_size(): i32 {
  return new Box().size;
}
