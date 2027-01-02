// A position below zero counts from the end.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const kept: { point: Point } = { point: { x: 0, y: 0 } };

export function case_at(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  const at: i32 = -1;
  kept.point = list.at(at)!;
  list[1]!.x = 5; // @error MT7030 "kept.point"
  return kept.point.x;
}

export function case_splice(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  const from: i32 = -1;
  kept.point = list[0]!;
  list.splice(from, 1);
  list[0]!.x = 5; // @error MT7030 "kept.point"
  return kept.point.x;
}
