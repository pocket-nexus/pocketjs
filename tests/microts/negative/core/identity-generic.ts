// The comparison is on a type parameter, and one call gives it an object type.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

function same<T>(a: T, b: T): boolean {
  return a === b; // @error MT2040
}

export function case_object_as_type_argument(): boolean {
  const point: Point = { x: 1, y: 2 };
  return same(point, { x: 1, y: 2 });
}
