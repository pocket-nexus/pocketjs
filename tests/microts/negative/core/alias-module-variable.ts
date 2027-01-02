// A module variable that is assigned has the object of a module constant as its first value.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  n: i32;
}

const origin: Point = { n: 1 };
let current = origin;

export function case_written(): i32 {
  current.n = 4; // @error MT7030 "origin"
  current = { n: 2 };
  return origin.n;
}
