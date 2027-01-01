// The local of a swap is written after the object is in its new slot.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


export function case_written_after_the_swap(): Point[] {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  const first = list[0]!;
  list[0] = list[1]!;
  list[1] = first;
  first.x = 9; // @error MT7030
  return list;
}
