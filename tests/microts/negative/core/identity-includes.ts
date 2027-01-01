// An array is searched for an object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}


export function case_includes(): boolean {
  const path: Point[] = [{ x: 1, y: 2 }];
  const wanted: Point = { x: 1, y: 2 };
  return path.includes(wanted); // @error MT2040
}
