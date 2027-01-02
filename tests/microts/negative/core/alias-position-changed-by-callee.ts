// The function that returns an element changes the variable its position came from.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
const kept: { point: Point } = { point: { x: 0, y: 0 } };

export function case_position_of_the_result(): i32 {
  let at: i32 = 0;
  const pick = (index: i32): Point => {
    at = at + 1;
    return list[index]!;
  };
  kept.point = pick(at);
  list[at] = { x: 100, y: 0 };
  kept.point.x = 5; // @error MT7030 "list"
  return list[0]!.x;
}
