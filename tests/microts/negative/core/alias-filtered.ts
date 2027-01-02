// A filtered array holds the objects of its source.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}

const units = (): Unit[] => [
  { name: "a", at: { x: 1, y: 1 } },
  { name: "b", at: { x: 2, y: 2 } },
];

export function case_written_through_the_result(): Unit[] {
  const list = units();
  const near = list.filter((unit) => unit.at.x < 2);
  near[0]!.name = "near"; // @error MT7030
  return list;
}
