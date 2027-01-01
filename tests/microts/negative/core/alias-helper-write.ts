// The write is in a function that gets one of the names as its argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const move = (point: Point): void => {
  point.x += 1;
};

export function case_written_by_the_callee(): Point[] {
  const list: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  list.push(point);
  move(point); // @error MT7030
  return list;
}
