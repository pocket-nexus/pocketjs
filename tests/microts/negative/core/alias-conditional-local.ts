// A local is initialised with one of two objects and is written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


const move = (first: boolean): Point[] => {
  const a: Point = { x: 1, y: 1 };
  const b: Point = { x: 2, y: 2 };
  const chosen = first ? a : b;
  chosen.x = 9; // @error MT7030
  return [a, b];
};

export function case_one_of_two_objects(): Point[] {
  return [...move(true), ...move(false)];
}
