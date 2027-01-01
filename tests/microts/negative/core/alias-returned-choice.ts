// A function returns one of its two parameters, and the result is written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


const larger = (a: Point, b: Point): Point => (a.x > b.x ? a : b);

export function case_result_of_a_choice(): Point[] {
  const a: Point = { x: 1, y: 1 };
  const b: Point = { x: 2, y: 2 };
  const top = larger(a, b);
  top.x = 0; // @error MT7030
  return [a, b];
}
