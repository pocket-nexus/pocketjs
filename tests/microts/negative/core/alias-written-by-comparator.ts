// A comparator writes the elements of a copy of an array, which has the same objects.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_sorted_copy(): i32 {
  const list: Point[] = [{ x: 2, y: 0 }, { x: 1, y: 0 }];
  const sorted = list.toSorted((a, b) => {
    a.y = 1; // @error MT7030 "list"
    return a.x - b.x;
  });
  return sorted.length + list[0]!.y;
}
