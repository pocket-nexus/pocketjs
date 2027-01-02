// A function keeps an element of an array and then moves the elements. The caller writes the
// element at its new position.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const kept: { point: Point } = { point: { x: 0, y: 0 } };

function keepAndInsert(source: { point: Point }, list: Point[]): void {
  kept.point = source.point;
  list.unshift({ x: 9, y: 9 });
}

export function case_new_position(): Point {
  const list: Point[] = [{ x: 1, y: 1 }];
  keepAndInsert({ point: list[0]! }, list);
  list[1]!.x = 5; // @error MT7030 "kept.point"
  return kept.point;
}
