// The index of an element is asked for, and the elements are arrays.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_index_of(): i32 {
  const rows: i32[][] = [[1], [2]];
  const second = rows[1]!;
  return rows.indexOf(second); // @error MT2040
}
