// A loop moves each element one slot down, and pop removes the last slot.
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


export function case_element_written_after_the_shift(): Unit[] {
  const list = units();
  list.push({ name: "c", at: { x: 3, y: 3 } });
  for (let i: i32 = 1; i < list.length; i++) list[i - 1] = list[i]!;
  list.pop();
  list[0]!.name = "first"; // @error MT7030
  return list;
}
