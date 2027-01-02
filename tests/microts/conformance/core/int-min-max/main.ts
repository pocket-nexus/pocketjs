import { abs, clamp, max, min, type i32, type i64, type u8, type u32 } from "@pocketjs/framework/solid/std";

export function case_min_max(): i32[] {
  const a: i32 = -3;
  const b: i32 = 8;
  return [min(a, b), min(b, a), max(a, b), max(b, a), min(a, a)];
}

export function case_literal_operand(): i32[] {
  const a: i32 = 12;
  return [min(a, 10), max(a, 20), max(a, 0)];
}

export function case_abs(): i32[] {
  const a: i32 = -3;
  return [abs(a), abs(3), abs(a - a), abs(-2147483647)];
}

export function case_clamp(): i32[] {
  const bound = (x: i32): i32 => clamp(x, -10, 10);
  return [bound(-11), bound(-10), bound(0), bound(10), bound(99)];
}

export function case_clamp_crossed_bounds(): i32 {
  const x: i32 = 5;
  return clamp(x, 8, 2);
}

export function case_math_object(): i32[] {
  const a: i32 = -3;
  const b: i32 = 8;
  return [Math.min(a, b), Math.max(a, b), Math.abs(a)];
}

export function case_sign(): i32[] {
  const values: i32[] = [-20, 0, 20];
  return values.map((value) => Math.sign(value));
}

export function case_unsigned(): u32[] {
  const a: u32 = 4000000000;
  const b: u32 = 3;
  return [min(a, b), max(a, b), clamp(a, 10, 3000000000)];
}

export function case_bytes(): u8[] {
  const a: u8 = 200;
  return [min(a, 128), max(a, 250), clamp(a, 0, 199)];
}

export function case_wide(): i64[] {
  const a: i64 = -5000000000;
  return [abs(a), min(a, 0), max(a, 5000000000)];
}

export function case_running_maximum(): i32[] {
  const values: i32[] = [3, 1, 4, 1, 5, 9, 2, 6];
  let highest: i32 = -2147483648;
  let lowest: i32 = 2147483647;
  for (const value of values) {
    highest = max(highest, value);
    lowest = min(lowest, value);
  }
  return [lowest, highest];
}
