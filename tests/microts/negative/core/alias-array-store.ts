// One object is pushed in every round of a loop and written in the next.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_one_object_for_all_rounds(): Point[] {
  const path: Point[] = [];
  const point: Point = { x: 0, y: 0 };
  for (let i: i32 = 0; i < 3; i++) {
    point.x = i; // @error MT7030
    path.push(point);
  }
  return path;
}
