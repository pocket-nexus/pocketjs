// The elements that `join` writes are objects.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

export function case_text(): string {
  const points: Point[] = [{ x: 1 }, { x: 2 }];
  return points.join("/"); // @error MT2013
}
