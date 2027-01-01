// The element leaves the array while a local that names it is still written.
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

export function case_written_after_the_removal(): Unit[] {
  const list = units();
  const first = list[0]!;
  list.shift(); // @error MT7030
  first.name = "gone";
  return list;
}
