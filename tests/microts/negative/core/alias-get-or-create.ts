// A new object is stored in the array and written by the name it was made under.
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

export function case_written_after_it_was_added(): Unit[] {
  const list = units();
  const added: Unit = { name: "c", at: { x: 0, y: 0 } };
  if (!list.some((unit) => unit.name === added.name)) list.push(added);
  added.at.x += 10; // @error MT7030
  return list;
}
