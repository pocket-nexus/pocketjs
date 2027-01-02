import type { i32, i64, u8, u32 } from "@pocketjs/framework/solid/std";

function relation(a: i32, b: i32): boolean[] {
  return [a < b, a <= b, a > b, a >= b, a === b, a !== b];
}

export function case_less(): boolean[] {
  return relation(-3, 2);
}

export function case_equal(): boolean[] {
  return relation(7, 7);
}

export function case_greater(): boolean[] {
  return relation(0, -1);
}

export function case_unsigned_high_bit(): boolean[] {
  const high: u32 = 4000000000;
  const low: u32 = 5;
  return [high > low, low < high, high === 4000000000];
}

export function case_wide(): boolean[] {
  const a: i64 = 5000000000;
  const b: i64 = 5000000001;
  return [a < b, a + 1 === b, -a < -b];
}

export function case_bytes(): boolean {
  const a: u8 = 200;
  const b: u8 = 100;
  return a > b && b < 128 && a >= 128;
}

export function case_range_test(): boolean[] {
  const inside = (x: i32): boolean => 0 <= x && x < 10;
  return [inside(-1), inside(0), inside(9), inside(10)];
}

export function case_literal_on_the_left(): boolean[] {
  const n: i32 = 4;
  return [5 > n, 4 === n, 3 >= n];
}
