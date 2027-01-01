// A function returns its optional parameter or a new object, and the result is then written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

function orOrigin(point?: Point): Point {
  point ??= { x: 0 };
  return point;
}

export function case_element(): i32 {
  const points: Point[] = [{ x: 1 }];
  const point = orOrigin(points.at(0));
  point.x = 5; // @error MT7030
  return points[0]!.x;
}
