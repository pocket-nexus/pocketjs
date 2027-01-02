// A loop writes the elements of an array through a type with fewer properties.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Column {
  x: i32;
}

export function case_for_of(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }];
  for (const column of list as Column[]) column.x = 9; // @error MT7032
  return list[0]!.x;
}

export function case_for_each(): i32 {
  const list: Point[] = [{ x: 1, y: 1 }];
  (list as Column[]).forEach((column) => {
    column.x = 9; // @error MT7032
  });
  return list[0]!.x;
}
