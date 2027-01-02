// The second name is the variable a stored closure captured.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_after_the_capture(): i32 {
  const readers: (() => i32)[] = [];
  const point: Point = { x: 1, y: 2 };
  readers.push(() => point.x);
  point.x = 5; // @error MT7030
  return readers[0]!();
}
