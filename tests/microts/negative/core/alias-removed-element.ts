// An element is written through a local, and it leaves the array while the local is in use.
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


export function case_read_after_the_removal(): i32[] {
  const list = units();
  const first = list[0]!;
  first.at.x = 9;
  const sum = list.reduce((total, unit) => total + unit.at.x, 0);
  list.shift(); // @error MT7030
  return [sum, list.length, first.at.x];
}
