// A function returns one of two fields of its parameter, and the result is written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Pair {
  left: Point;
  right: Point;
}

const pick = (pair: Pair, left: boolean): Point => (left ? pair.left : pair.right);

export function case_result_of_a_choice(): Pair {
  const pair: Pair = { left: { x: 1, y: 1 }, right: { x: 2, y: 2 } };
  const side = pick(pair, true);
  side.x = 10; // @error MT7030
  return pair;
}
