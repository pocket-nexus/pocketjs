// The second name is an element of an array that a function stored its argument in.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const add = (list: Point[], point: Point): void => {
  list.push(point);
};

export function case_written_after_the_call(): Point[] {
  const list: Point[] = [];
  const point: Point = { x: 1, y: 2 };
  add(list, point);
  point.x = 9; // @error MT7030
  return list;
}
