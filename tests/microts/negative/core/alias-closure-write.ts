// The write is in a local function that captured one of the names.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_by_a_local_function(): Point[] {
  const list: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  const move = (): void => {
    point.x += 1;
  };
  list.push(point);
  move(); // @error MT7030
  return list;
}
