// The object around the named one is replaced while the name is still written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_after_the_replacement(): i32 {
  let unit: { at: Point; life: i32 } = { at: { x: 1, y: 1 }, life: 3 };
  const at = unit.at;
  unit = { at: { x: 0, y: 0 }, life: 1 }; // @error MT7030
  at.x = 3;
  return unit.at.x + at.x;
}
