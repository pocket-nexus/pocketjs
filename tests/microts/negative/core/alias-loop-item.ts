// The variable of a loop is stored in a second array, which is then written.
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

export function case_written_through_the_second_array(): Unit[] {
  const list = units();
  const kept: Unit[] = [];
  for (const unit of list) if (unit.at.y > 1) kept.push(unit);
  kept[0]!.at.y = 0; // @error MT7030
  return list;
}
