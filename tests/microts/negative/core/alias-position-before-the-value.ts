// The position of `with` is the one the variable had before the value was evaluated.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

export function case_assigned_in_the_value(): i32 {
  const list: Point[] = [{ x: 1 }, { x: 2 }];
  const point: Point = { x: 3 };
  let at: i32 = 0;
  const next = list.with(at, ((at = 1), point));
  next[1] = { x: 0 };
  point.x = 5; // @error MT7030 "`point`"
  return next[0]!.x + at;
}
