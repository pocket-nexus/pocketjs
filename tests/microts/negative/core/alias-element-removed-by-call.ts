// The function that removes an element gets the array while a local names the element.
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

const removeFirst = (list: Unit[]): void => {
  list.splice(0, 1);
};

export function case_written_after_the_call(): Unit[] {
  const list = units();
  const second = list[1]!;
  removeFirst(list); // @error MT7030
  second.name = "second";
  return list;
}
