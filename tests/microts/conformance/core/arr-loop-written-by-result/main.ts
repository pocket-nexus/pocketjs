// A loop runs over an array while its body writes an element through the result of a call: a
// method, a function with the object as argument, a function over module state, and `at`.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Cell {
  n: i32;
}

interface Row {
  part: { cells: Cell[] };
}

class Board {
  readonly cells: Cell[] = [{ n: 1 }, { n: 2 }, { n: 3 }];
  readonly marks: Cell[] = [{ n: 0 }];

  cell(index: i32): Cell {
    return this.cells[index]!;
  }

  mark(): Cell {
    return this.marks[0]!;
  }

  raiseLast(): i32[] {
    const seen: i32[] = [];
    for (const cell of this.cells) {
      this.cell(2).n += 10;
      seen.push(cell.n);
    }
    return seen;
  }

  count(): i32 {
    for (const _ of this.cells) this.mark().n += 1;
    return this.mark().n;
  }
}

const shared: Board = new Board();

function lastOf(board: Board): Cell {
  return board.cells[board.cells.length - 1]!;
}

function sharedLast(): Cell {
  return shared.cells[2]!;
}

export function case_method(): string {
  const board = new Board();
  return `${board.raiseLast().join()} ${board.count()}`;
}

export function case_argument(): i32 {
  const board = new Board();
  for (const _ of board.cells) lastOf(board).n *= 2;
  return board.cells[2]!.n;
}

export function case_module_state(): string {
  const seen: i32[] = [];
  for (const cell of shared.cells) {
    sharedLast().n += 5;
    seen.push(cell.n);
  }
  return seen.join();
}

export function case_element_by_at(): string {
  const rows: Row[] = [{ part: { cells: [{ n: 1 }, { n: 2 }] } }];
  const seen: i32[] = [];
  for (const cell of rows[0]!.part.cells) {
    rows.at(0)!.part.cells[1]!.n = 9;
    seen.push(cell.n);
  }
  return seen.join();
}
