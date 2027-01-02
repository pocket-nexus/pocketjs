// A tuple starts with a name, and any number of values follow.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  cells: [string, ...i32[]];
}

const row: Row = { cells: ["a", 1, 2] }; // @error MT1041

export function case_cells(): i32 {
  return row.cells.length;
}
