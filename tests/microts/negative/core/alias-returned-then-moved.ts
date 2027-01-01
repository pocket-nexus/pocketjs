// A function keeps an object and returns it, and another function writes what is kept.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const moving: Point[] = [];

function spawn(x: i32): Point {
  const point: Point = { x, y: 0 };
  moving.push(point);
  return point;
}

function moveAll(): void {
  for (const point of moving) point.x += 1;
}

export function case_read_after_the_move(): i32 {
  const point = spawn(4); // @error MT7030
  moveAll();
  return point.x;
}
