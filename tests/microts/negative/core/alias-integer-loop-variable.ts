// The position of an element is the variable of a loop over numbers, which has another value in
// every round.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const last: { point: Point } = { point: { x: 0, y: 0 } };
const beforeLast: { point: Point } = { point: { x: 0, y: 0 } };

export function case_for_of(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  for (const at of [0, 1]) {
    beforeLast.point = last.point;
    list[at] = { x: 10, y: 0 };
    last.point = list[at]!;
  }
  beforeLast.point.x = 5; // @error MT7030
  return list[0]!.x;
}

export function case_callback(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  [0, 1].forEach((at) => {
    beforeLast.point = last.point;
    list[at] = { x: 10, y: 0 };
    last.point = list[at]!;
  });
  beforeLast.point.x = 5; // @error MT7030
  return list[0]!.x;
}
