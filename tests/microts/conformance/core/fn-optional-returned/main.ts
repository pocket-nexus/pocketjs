// A function returns its optional parameter, or the new object that it put there.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

interface Box {
  corner: Point;
}

const moved = (point?: Point): Point => {
  point ??= { x: 10 };
  point.x += 1;
  return point;
};

const cornerOf = (box?: Box): Point => {
  box ??= { corner: { x: 20 } };
  return box.corner;
};

const stepped = (point: Point | undefined): Point | undefined => {
  if (point !== undefined) point.x += 1;
  return point;
};

export function case_omitted(): i32 {
  const point = moved();
  point.x += 100;
  return point.x;
}

export function case_given(): Point {
  const own: Point = { x: 1 };
  moved(own).x *= 5;
  return own;
}

export function case_element_read(): i32[] {
  const points: Point[] = [{ x: 1 }];
  return [moved(points.at(0)).x, moved(points.at(1)).x, points[0]!.x, points.length];
}

export function case_part(): i32[] {
  const boxes: Box[] = [{ corner: { x: 3 } }];
  return [cornerOf(boxes.at(0)).x, cornerOf(boxes.at(5)).x, cornerOf().x];
}

export function case_optional_place(): Point[] {
  const points: Point[] = [{ x: 1 }, { x: 2 }];
  const found = stepped(points.find(({ x }) => x === 2));
  if (found !== undefined) found.x *= 3;
  const missing = stepped(points.find(({ x }) => x === 99));
  if (missing !== undefined) missing.x = 0;
  return points;
}
