// An array has one object at two positions. One of them is removed and written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_first_of_two(): Point[] {
  const point: Point = { x: 1, y: 1 };
  const list: Point[] = [point, point, { x: 7, y: 7 }];
  const first = list.shift()!;
  list[1] = { x: 3, y: 3 };
  first.x = 5; // @error MT7030
  return list;
}
