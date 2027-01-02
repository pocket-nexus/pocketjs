// One object is an element of two arrays and is written through one of them.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_through_one_array(): Point[] {
  const left: Point[] = [];
  const right: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  left.push(point);
  right.push(point);
  left[0]!.x = 8; // @error MT7030
  return right;
}
