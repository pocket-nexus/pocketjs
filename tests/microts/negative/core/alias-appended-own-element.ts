// An array gets its last element once more, by a write at its length.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_at_the_length(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }];
  list[list.length] = list[list.length - 1]!;
  list[0]!.x = 5; // @error MT7030 "list"
  return list[1]!.x;
}
