// Two objects are compared with ===.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_same_fields(): boolean {
  const a: Point = { x: 1, y: 2 };
  const b: Point = { x: 1, y: 2 };
  return a === b; // @error MT2040
}
