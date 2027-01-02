// Two names of an array of numbers. A function reads the numbers, or how many there are, through one
// of them after a write through the other one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  cells: i32[];
}

function sum(row: Row): i32 {
  let total: i32 = 0;
  for (const cell of row.cells) total += cell;
  return total;
}

const size = (row: Row): i32 => row.cells.length;

export function case_numbers(): i32 {
  const cells: i32[] = [7];
  const row: Row = { cells };
  cells[0] = 1; // @error MT7030 "row.cells"
  return sum(row);
}

// The write is at the length of the array.
export function case_length(): i32 {
  const cells: i32[] = [];
  const row: Row = { cells };
  cells[0] = 1; // @error MT7030 "row.cells"
  return size(row);
}
