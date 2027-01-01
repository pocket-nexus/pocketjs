// A new first element moves the element that a local names.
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

export function case_written_after_unshift(): Unit[] {
  const list = units();
  const second = list[1]!;
  list.unshift({ name: "c", at: { x: 3, y: 3 } }); // @error MT7030
  second.name = "second";
  return list;
}
