import { fill, type f64, type i32 } from "@pocketjs/framework/solid/std";

export function case_reverse(): i32[][] {
  const even: i32[] = [1, 2, 3, 4];
  const odd: i32[] = [1, 2, 3];
  const empty: i32[] = [];
  even.reverse();
  odd.reverse();
  empty.reverse();
  return [even, odd, empty];
}

export function case_to_reversed(): i32[][] {
  const values: i32[] = [1, 2, 3];
  const back = values.toReversed();
  return [values, back];
}

export function case_fill_method(): i32[] {
  const values: i32[] = [1, 2, 3, 4];
  values.fill(0);
  return values;
}

export function case_fill_method_range(): i32[][] {
  const a: i32[] = [1, 2, 3, 4];
  const b: i32[] = [1, 2, 3, 4];
  const c: i32[] = [1, 2, 3, 4];
  a.fill(0, 1, 3);
  b.fill(0, 2);
  c.fill(0, -3, -1);
  return [a, b, c];
}

export function case_std_fill(): i32 {
  const count: i32 = 5;
  const values: i32[] = fill(count, 7);
  let sum: i32 = 0;
  for (const value of values) sum += value;
  return sum * 10 + values.length;
}

export function case_std_fill_negative_count(): i32 {
  const values: f64[] = fill(-2, 0.5);
  return values.length;
}

export function case_std_fill_copies_each_element(): i32[][] {
  const row: i32[] = [0, 0];
  const grid: i32[][] = fill(3, row);
  grid[1]![0] = 5;
  return grid;
}

export function case_std_fill_strings(): string[] {
  return fill(3, "ab");
}

export function case_filled_then_written(): boolean[] {
  const flags: boolean[] = fill(4, false);
  flags[2] = true;
  return flags;
}
