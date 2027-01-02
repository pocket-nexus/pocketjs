// The object around the named one is replaced after a write through the name, while the name is in use.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


export function case_read_after_the_replacement(): i32[] {
  let unit: { at: Point; life: i32 } = { at: { x: 1, y: 1 }, life: 3 };
  const at = unit.at;
  at.x = 3;
  const before = unit.at.x;
  unit = { at: { x: 0, y: 0 }, life: 1 }; // @error MT7030
  return [before, unit.at.x, at.x];
}
