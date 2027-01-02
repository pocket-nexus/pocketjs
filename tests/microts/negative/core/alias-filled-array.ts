// `fill` stores one object at every position, and an element is then written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Cell {
  count: i32;
}

export function case_new_object(): i32 {
  const cells: Cell[] = new Array<Cell>(3).fill({ count: 0 });
  cells[0]!.count = 5; // @error MT7030
  return cells[1]!.count;
}

export function case_named_object(): i32 {
  const empty: Cell = { count: 0 };
  const cells: Cell[] = [{ count: 1 }, { count: 2 }];
  cells.fill(empty);
  empty.count = 5; // @error MT7030
  return cells[1]!.count;
}
