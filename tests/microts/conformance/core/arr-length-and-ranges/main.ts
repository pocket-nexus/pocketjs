// Lengths and ranges that are constants, variables, beyond the array or inside the array they are copied to.
import { type i32, type u8, copyRange, fillRange, insert, truncate } from "@pocketjs/framework/solid/std";

const row = (n: i32): i32[] => Array.from({ length: n }, (_, i) => i as i32);

export function case_new_array(): i32[] {
  const f = (n: i32): i32[] => new Array<i32>(n).fill(7);
  return [...f(2), ...f(0)];
}

export function case_from_length(): i32[] {
  const f = (n: i32): i32[] => Array.from({ length: n }, (_, i) => i * i);
  return [...f(3), ...f(0)];
}

export function case_copy_inside(): i32[] {
  const xs = row(6);
  copyRange(xs, 2, xs, 0, 3);
  return xs;
}

export function case_copy_inside_back(): i32[] {
  const xs = row(6);
  copyRange(xs, 0, xs, 2, 3);
  return xs;
}

export function case_copy_rows(): i32[][] {
  const g = [row(3), [9, 9, 9]];
  copyRange(g[1]!, 0, g[0]!, 1, 2);
  return g;
}

export function case_copy_rows_by_variable(): i32[][] {
  const g = [row(3), [9, 9, 9]];
  const shift = (to: i32, from: i32): void => { copyRange(g[to]!, 0, g[from]!, 1, 2); };
  shift(1, 0);
  shift(0, 0);
  return g;
}

export function case_fill_part(): i32[] {
  const xs = row(5);
  fillRange(xs, 1, 3, 8);
  xs.fill(0, 3);
  xs.fill(5, -1);
  return xs;
}

export function case_remove_range(): i32[] {
  const xs = row(6);
  xs.splice(1, 2);
  xs.splice(3);
  return xs;
}

export function case_insert_ends(): i32[] {
  const xs = row(2);
  insert(xs, 0, 8);
  insert(xs, xs.length, 9);
  return xs;
}

export function case_truncate_longer(): i32[] {
  const xs = row(3);
  truncate(xs, 9);
  const a = xs.length;
  truncate(xs, 1);
  return [a, ...xs];
}

export function case_slice_bounds(): i32[][] {
  const xs = row(5);
  const f = (a: i32, b: i32): i32[] => xs.slice(a, b);
  return [f(-2, 9), f(1, -1), f(3, 1), f(-9, 2), xs.slice(), xs.slice(-1)];
}

export function case_splice_bounds(): i32[][] {
  const xs = row(6);
  const a = xs.splice(-2, 1);
  const b = xs.splice(1, 99);
  const c = xs.splice(0, 0, 7, 8);
  return [a, b, c, xs];
}

export function case_bytes_filled(): u8[] {
  const xs: u8[] = new Array<u8>(3).fill(255);
  fillRange(xs, 0, 1, 1);
  return xs;
}

export function case_nested_filled(): i32[][] {
  const g = Array.from({ length: 2 }, () => new Array<i32>(2).fill(0));
  g[0]![1] = 5;
  return g;
}

export function case_concat_self(): i32[] {
  const xs = row(2);
  xs.push(...xs);
  return xs.concat(xs, [9]);
}
