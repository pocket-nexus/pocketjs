// Each iteration of a `for` statement with `let` has its own copy of the variable.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_escaping_closures(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 3; i++) readers.push(() => i);
  return readers.map((read) => read());
}

export function case_called_in_the_same_iteration(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const read = (): i32 => i * 10;
    out.push(read());
  }
  return out;
}

export function case_inside_map(): i32[][] {
  const rows: i32[][] = [];
  for (let i: i32 = 1; i < 4; i++) rows.push([1, 2].map((value) => value * i));
  return rows;
}
