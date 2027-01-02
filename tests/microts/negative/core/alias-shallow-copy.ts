// A spread copies the fields and shares the objects in them.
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

export function case_nested_object_of_the_copy(): Unit[] {
  const source = units()[0]!;
  const changed: Unit = { ...source, name: "t" };
  changed.at.x = 2; // @error MT7030
  return [source, changed];
}
