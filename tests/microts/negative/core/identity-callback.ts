// The comparison is in the callback of a search by element.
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

export function case_index_of_an_object(): i32 {
  const list = units();
  const wanted = list[1]!;
  return list.findIndex((unit) => unit.at === wanted.at); // @error MT2040
}
