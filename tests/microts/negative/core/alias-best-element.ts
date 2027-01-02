// A variable gets another element in a loop and is written after it.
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


export function case_element_with_the_largest_field(): Unit[] {
  const list = units();
  let best = list[0]!;
  for (const unit of list) if (unit.at.x > best.at.x) best = unit;
  best.name = "best"; // @error MT7030
  return list;
}
