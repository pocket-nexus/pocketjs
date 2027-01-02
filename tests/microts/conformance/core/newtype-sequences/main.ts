// A newtype over an array or a tuple has every member of its base, and a write through it is
// a write to the base.
import { copy, type i32, len } from "@pocketjs/framework/solid/std";

type Row = i32[] & { readonly __newtype?: "Row" };
type Pair = [i32, string] & { readonly __newtype?: "Pair" };
type Corner = [i32, i32] & { readonly __newtype?: "Corner" };

interface Cell {
  n: i32;
  next: Cell | null;
}
type Cells = Cell[] & { readonly __newtype?: "Cells" };
type Grid = Row[] & { readonly __newtype?: "Grid" };

const text = (row: Row): string => row.map((n) => `${n}`).join(",");

export function case_reads(): string {
  const row: Row = [3, 1, 2];
  let sum: i32 = 0;
  for (const n of row) sum += n;
  const [first, ...rest] = row;
  return `${row.length} ${len(row)} ${row[1]} ${row.at(-1)} ${row.indexOf(2)} ${row.includes(9)} ${sum} ${first} ${rest.length} ${[0, ...row].length} ${row.slice(1).join("+")}`;
}

export function case_changes(): string {
  const row: Row = [3, 1, 2];
  row.push(4);
  row[0] = 9;
  row[1]! += 10;
  row[2]!++;
  const last = row.pop();
  row.sort((a, b) => a - b);
  row.unshift(0);
  return `${last} ${text(row)}`;
}

export function case_tuple(): string {
  const pair: Pair = [1, "a"];
  const corner: Corner = [3, 4];
  pair[0] += 5;
  pair[1] = `${pair[1]}b`;
  corner[1] = pair[0];
  const [n, name] = pair;
  return `${n} ${name} ${pair.length} ${corner[0]} ${corner[1]}`;
}

function append(list: i32[], n: i32): void {
  list.push(n);
}

function appendRow(row: Row, n: i32): void {
  row.push(n);
}

export function case_written_through_the_base(): string {
  const row: Row = [1];
  const plain: i32[] = row;
  plain.push(2);
  append(row, 3);
  appendRow(row, 4);
  return `${plain.length} ${row.length} ${text(row)}`;
}

export function case_objects(): string {
  const cells: Cells = [{ n: 1, next: null }, { n: 2, next: null }];
  const first = cells[0]!;
  first.n = 10;
  cells[1]!.n += cells[0]!.n;
  cells.push({ n: 5, next: { n: 6, next: null } });
  for (const cell of cells) cell.n++;
  const last = cells[2]!;
  if (last.next !== null) last.next.n = last.n;
  return cells.map(({ n, next }) => `${n}/${next === null ? "-" : `${next.n}`}`).join(" ");
}

const pick = (cells: Cells, at: i32): Cell => cells[at]!;

export function case_returned_element(): string {
  const cells: Cells = [{ n: 1, next: null }, { n: 2, next: null }];
  pick(cells, 1).n = 7;
  const found = cells.find(({ n }) => n === 1);
  if (found !== undefined) found.n = 4;
  return `${cells[0]!.n} ${cells[1]!.n}`;
}

const board: { rows: Grid; top: Row } = { rows: [[1, 2], [3]], top: [7] };

export function case_nested(): string {
  board.rows[0]![1] = 20;
  board.rows[1]!.push(30);
  board.top.push(8);
  const row = board.rows[1]!;
  row[0] = 5;
  const own = copy(board.rows[0]!);
  own.push(99);
  return `${board.rows.map(text).join(" ")} ${text(board.top)} ${text(own)}`;
}

export function case_moved_within(): string {
  const cells: Cells = [{ n: 1, next: null }, { n: 2, next: null }, { n: 3, next: null }];
  const taken = cells[0]!;
  cells[0] = cells[cells.length - 1]!;
  cells.pop();
  taken.n = 9;
  cells[0]!.n += taken.n;
  return `${taken.n} ${cells.map(({ n }) => `${n}`).join(" ")}`;
}

function firstOf<T>(list: readonly T[]): T | undefined {
  return list[0];
}

export function case_generic(): string {
  const row: Row = [6, 7];
  const cells: Cells = [{ n: 8, next: null }];
  return `${firstOf(row)} ${firstOf(cells)?.n}`;
}
