// An element that may be absent is compared with an object.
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

export function case_element_and_object(): i32 {
  const list = units();
  const last = list[1];
  for (let i: i32 = 0; i < list.length; i++) {
    if (list[i] === last) return i; // @error MT2040
  }
  return -1;
}
