// A generic function joins an array, and a call passes arrays of objects.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

const list = <T>(values: readonly T[]): string => `[${values.join()}]`; // @error MT7042

export function case_list(): string {
  const points: Point[] = [{ x: 1 }];
  return list(["a"]) + list(points);
}
