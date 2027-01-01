// The result of a function that returns a part of its argument is the argument of another one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Cell {
  value: i32;
  marks: string[];
}

interface Board {
  rows: Cell[][];
}

const board = (): Board => ({
  rows: [
    [{ value: 1, marks: [] }, { value: 2, marks: [] }],
    [{ value: 3, marks: [] }, { value: 4, marks: [] }, { value: 5, marks: [] }],
  ],
});

const values = (target: Board): i32[][] => target.rows.map((row) => row.map((cell) => cell.value));

const row = (target: Board, y: i32): Cell[] => target.rows[y]!;
const cellOf = (cells: Cell[], x: i32): Cell => cells[x]!;
const last = (cells: Cell[]): Cell => cells[cells.length - 1]!;

export function case_call_on_a_call(): i32[][] {
  const own = board();
  cellOf(row(own, 1), 0).value = 30;
  last(row(own, 0)).value += 20;
  return values(own);
}

const cell = (target: Board, x: i32, y: i32): Cell => cellOf(row(target, y), x);

export function case_function_of_two_calls(): i32[][] {
  const own = board();
  cell(own, 1, 1).value = 44;
  const corner = cell(own, 0, 0);
  corner.value = 11;
  corner.marks.push("c");
  return [...values(own), [own.rows[0]![0]!.marks.length]];
}

export function case_row_grows(): i32[][] {
  const own = board();
  row(own, 0).push({ value: 7, marks: [] });
  last(row(own, 0)).value *= 2;
  return values(own);
}

const marked = (cells: Cell[]): Cell | undefined => cells.find((one) => one.marks.length > 0);

export function case_optional_then_field(): string[] {
  const own = board();
  cell(own, 2, 1).marks.push("m");
  const marksOf = (one: Cell): string[] => one.marks;
  const found = marked(row(own, 1));
  if (found !== undefined) marksOf(found).push("n");
  return own.rows[1]![2]!.marks;
}

function raise(one: Cell, amount: i32): Cell {
  one.value += amount;
  return one;
}

export function case_returned_parameter_and_element(): i32[][] {
  const own = board();
  raise(raise(cell(own, 1, 0), 10), 5).marks.push("r");
  raise(last(row(own, 1)), -5);
  return [...values(own), [own.rows[0]![1]!.marks.length]];
}

class Screen {
  board: Board = board();

  row(y: i32): Cell[] {
    return row(this.board, y);
  }

  cell(x: i32, y: i32): Cell {
    return this.row(y)[x]!;
  }
}

export function case_methods(): i32[][] {
  const screen = new Screen();
  screen.cell(0, 1).value = 0;
  last(screen.row(1)).value = screen.cell(1, 1).value * 100;
  return values(screen.board);
}

// As a function value the function yields objects that are read and not written.
export function case_as_a_callback(): i32[] {
  const own = board();
  const ends = own.rows.map(last);
  return [...ends.map((one) => one.value), own.rows[1]![2]!.value];
}
