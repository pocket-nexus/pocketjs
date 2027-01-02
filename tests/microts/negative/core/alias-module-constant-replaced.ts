// A module constant names an element of an array, and a function replaces the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  n: i32;
}

const table: { rows: Point[] } = { rows: [{ n: 1 }, { n: 2 }] };
const first = table.rows[0]!;

export function case_element(): i32 {
  first.n = 4;
  return table.rows[0]!.n;
}

export function case_replaced(): i32 {
  table.rows = []; // @error MT7030 "first"
  return table.rows.length;
}
