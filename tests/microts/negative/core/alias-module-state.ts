// One function keeps the object in the module, and another one writes what the module keeps.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


const kept: Point[] = [];

function keep(point: Point): void {
  kept.push(point);
}

function moveKept(): void {
  for (const point of kept) point.x += 1;
}

export function case_read_by_the_name_of_the_caller(): i32 {
  const point: Point = { x: 1, y: 1 };
  keep(point); // @error MT7030
  moveKept();
  return point.x;
}
