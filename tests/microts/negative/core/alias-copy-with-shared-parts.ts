// One object is in a value twice. A copy of the value has it twice too, whichever way the copy
// is made and also when the first value is not used any more.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

interface Pair {
  left: Point;
  right: Point;
}

const twice = (point: Point): Point[] => [point, point];
const pairOf = (point: Point): Pair => ({ left: point, right: point });

export function case_slice(): i32 {
  const copy = twice({ x: 1 }).slice();
  copy[0]!.x = 5; // @error MT7030 "`copy[0]`"
  return copy[1]!.x;
}

export function case_spread(): i32 {
  const list = twice({ x: 1 });
  const copy = [...list];
  copy[0]!.x = 5; // @error MT7030 "`copy[0]`"
  return copy[1]!.x;
}

export function case_pushed(): i32 {
  const list = twice({ x: 1 });
  const all: Point[] = [];
  all.push(...list);
  all[0]!.x = 5; // @error MT7030 "`all[0]`"
  return all[1]!.x;
}

export function case_flat_map(): i32 {
  const copy = [{ x: 1 }].flatMap((point) => [point, point]);
  copy[0]!.x = 5; // @error MT7030 "`copy[0]`"
  return copy[1]!.x;
}

export function case_stored(): i32 {
  const pair = pairOf({ x: 1 });
  const holder: { pair: Pair } = { pair };
  holder.pair.left.x = 5; // @error MT7030 "`holder.pair.left`"
  return holder.pair.right.x;
}

export function case_popped(): i32 {
  const pairs: Pair[] = [pairOf({ x: 1 })];
  const last = pairs.pop()!;
  last.left.x = 5; // @error MT7030 "`last.left`"
  return last.right.x;
}

export function case_removed_range(): i32 {
  const list = [...twice({ x: 1 }), { x: 3 }];
  const removed = list.splice(0, 2);
  removed[0]!.x = 5; // @error MT7030 "`removed[0]`"
  return removed[1]!.x;
}

const first = (...points: Point[]): i32 => {
  points[0]!.x = 5;
  return points[1]!.x;
};

export function case_rest_parameter(): i32 {
  const point: Point = { x: 1 };
  return first(point, point); // @error MT7030 "names the same object"
}
