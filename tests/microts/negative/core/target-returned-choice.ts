// A function returns one of its two parameters, and the call is the target of an assignment.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const larger = (a: Point, b: Point): Point => (a.x > b.x ? a : b);

export function case_field_of_the_result(): Point[] {
  const a: Point = { x: 1, y: 1 };
  const b: Point = { x: 2, y: 2 };
  larger(a, b).x = 0; // @error MT7031
  return [a, b];
}
