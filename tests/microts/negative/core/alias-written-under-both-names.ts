// A function writes one field of an object under two names. The value it writes first is old
// after the second write, and the caller reads it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

interface Holder {
  point: Point;
}

function set(first: Point, second: Point): void {
  first.x = 1;
  second.x = 2;
}

export function case_written_under_both_names(): i32 {
  const point: Point = { x: 0 };
  const holder: Holder = { point };
  set(point, holder.point); // @error MT7030 "`point`"
  return point.x;
}
