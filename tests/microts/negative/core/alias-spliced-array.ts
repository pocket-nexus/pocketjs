// An element before the one that a local names is removed.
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

export function case_written_after_splice(): Unit[] {
  const list = units();
  const second = list[1]!;
  list.splice(0, 1); // @error MT7030
  second.name = "second";
  return list;
}
