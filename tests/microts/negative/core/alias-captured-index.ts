// Two closures of one lambda write two elements. The position of each is the variable that it
// captured.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const slots: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];

const setter = (at: i32): ((point: Point) => void) => (point) => {
  slots[at] = point;
};

export function case_two_closures(): i32 {
  const setFirst = setter(0);
  const setSecond = setter(1);
  const point: Point = { x: 3, y: 3 };
  setFirst(point);
  setSecond({ x: 5, y: 5 });
  point.x = 9; // @error MT7030 "slots"
  return slots[0]!.x;
}
