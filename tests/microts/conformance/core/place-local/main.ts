// A function returns a local that names a part of its argument: the result is that part.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Cell {
  value: i32;
  marks: string[];
}

const cell = (value: i32): Cell => ({ value, marks: [] });
const rows = (): Cell[][] => [[cell(1), cell(2)], [cell(3)], [cell(4), cell(5)]];
const values = (grid: readonly Cell[][]): i32[][] => grid.map((row) => row.map((one) => one.value));

function firstAbove(row: Cell[], least: i32): Cell | undefined {
  for (const one of row) if (one.value > least) return one;
  return undefined;
}

export function case_loop_variable(): i32[] {
  const row = [cell(1), cell(5), cell(9)];
  const found = firstAbove(row, 3);
  if (found !== undefined) found.value = 0;
  const next = firstAbove(row, 3);
  if (next !== undefined) next.value += 1;
  const missing = firstAbove(row, 50);
  if (missing !== undefined) missing.value = -1;
  return row.map((one) => one.value);
}

function search(grid: Cell[][], value: i32): Cell | undefined {
  for (const row of grid) {
    for (const one of row) if (one.value === value) return one;
  }
  return undefined;
}

export function case_variable_of_an_inner_loop(): i32[][] {
  const grid = rows();
  search(grid, 5)?.marks.push("five");
  const three = search(grid, 3);
  if (three !== undefined) three.value = 30;
  const five = search(grid, 5);
  if (five !== undefined) five.value = five.marks.length * 500;
  return values(grid);
}

function visited(row: Cell[], index: i32): Cell {
  const one = row[index]!;
  one.marks.push("v");
  return one;
}

export function case_element_written_before_it_is_returned(): string[] {
  const row = [cell(1), cell(2)];
  visited(row, 1).value = 20;
  const again = visited(row, 1);
  again.marks.push("w");
  return row.map((one) => `${one.value}${one.marks.join("")}`);
}

function marksAt(grid: Cell[][], y: i32, x: i32): string[] {
  const row = grid[y]!;
  const one = row[x]!;
  const marks = one.marks;
  return marks;
}

export function case_local_initialised_from_a_local(): string[] {
  const grid = rows();
  marksAt(grid, 2, 1).push("a");
  const marks = marksAt(grid, 2, 1);
  marks.push("b");
  return grid[2]![1]!.marks;
}

function counted(row: Cell[], value: i32): Cell | undefined {
  const found = row.find((one) => one.value === value);
  if (found !== undefined) found.marks.push("found");
  return found;
}

export function case_optional_local(): i32[] {
  const row = [cell(1), cell(2)];
  const two = counted(row, 2);
  if (two !== undefined) two.value = 7;
  counted(row, 7);
  counted(row, 8);
  return row.flatMap((one) => [one.value, one.marks.length]);
}

const both = (row: Cell[], index: i32): Cell => {
  const one = visited(row, index);
  return one;
};

export function case_local_initialised_by_a_call(): i32[] {
  const row = [cell(1), cell(2)];
  both(row, 0).value = 11;
  return [row[0]!.value, row[0]!.marks.length];
}

class Board {
  rows: Cell[][] = rows();

  free(): Cell | undefined {
    for (const row of this.rows) for (const one of row) if (one.marks.length === 0) return one;
    return undefined;
  }
}

export function case_method(): string {
  const board = new Board();
  for (const mark of ["x", "o", "x"]) board.free()?.marks.push(mark);
  return board.rows.flatMap((row) => row.map((one) => one.marks.join("") || "-")).join("");
}

export const shared: Cell[] = [cell(1), cell(2)];
export const probes = ["shared"];

const sharedAbove = (least: i32): Cell | undefined => {
  for (const one of shared) if (one.value > least) return one;
  return undefined;
};

export function case_loop_over_a_module_array(): void {
  const found = sharedAbove(1);
  if (found !== undefined) found.value = 22;
}
