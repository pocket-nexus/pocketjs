// The second name is another variable, which had a value of its own before.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_after_assignment(): Point[] {
  const current: Point = { x: 1, y: 2 };
  let saved: Point = { x: 0, y: 0 };
  saved = current;
  current.x = 5; // @error MT7030
  return [saved, current];
}
