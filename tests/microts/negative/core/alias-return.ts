// A function returns an object that it also stored.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const registry: Point[] = [];

function create(x: i32): Point {
  const point: Point = { x, y: 0 };
  registry.push(point);
  return point;
}

export function case_result_is_written(): Point[] {
  const point = create(4);
  point.y = 7; // @error MT7030
  return registry;
}
