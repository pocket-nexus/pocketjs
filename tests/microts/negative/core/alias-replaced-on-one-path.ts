// The element is replaced on one path only, so the later write reaches the array on the other.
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


const run = (replace: boolean): Unit[] => {
  const list = units();
  const first = list[0]!;
  if (replace) list[0] = { name: "c", at: { x: 3, y: 3 } }; // @error MT7030
  first.name = "first";
  return list;
};

export function case_written_after_the_branch(): Unit[] {
  return [...run(true), ...run(false)];
}
