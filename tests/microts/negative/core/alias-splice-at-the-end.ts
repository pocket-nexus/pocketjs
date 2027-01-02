// `splice` removes fewer elements than its count says, or puts as many elements as it removes.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const kept: { point: Point } = { point: { x: 0, y: 0 } };

export function case_count_past_the_end(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }];
  kept.point = list.at(-3)!;
  list.splice(-1, 5);
  list.at(-2)!.x = 5; // @error MT7030 "kept.point"
  return kept.point.x;
}

export function case_replaced(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }];
  kept.point = list.at(-2)!;
  list.splice(-1, 1, { x: 4, y: 4 });
  list.at(-2)!.x = 5; // @error MT7030 "kept.point"
  return kept.point.x;
}
