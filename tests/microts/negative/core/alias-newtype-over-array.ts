// An array of the base type that becomes a value of a newtype is a second name, and so is each
// further newtype over it. A write through one of them shows through the others.
import type { i32 } from "@pocketjs/framework/solid/std";

type Row = i32[] & { readonly __newtype?: "Row" };
type Column = i32[] & { readonly __newtype?: "Column" };
interface Cell {
  n: i32;
}
type Cells = Cell[] & { readonly __newtype?: "Cells" };

export function case_base_written(): i32 {
  const plain: i32[] = [1];
  const row: Row = plain;
  plain.push(2); // @error MT7030
  return row.length;
}

export function case_newtype_written(): i32 {
  const plain: i32[] = [1];
  const row: Row = plain;
  row.push(2); // @error MT7030
  return plain.length;
}

export function case_two_newtypes(): i32 {
  const plain: i32[] = [1];
  const row: Row = plain;
  const column: Column = plain;
  row[0] = 2; // @error MT7030
  return column[0]!;
}

const kept: { cell: Cell } = { cell: { n: 0 } };

export function case_element(): i32 {
  const cells: Cells = [{ n: 1 }];
  kept.cell = cells[0]!;
  cells[0]!.n = 2; // @error MT7030
  return kept.cell.n;
}
