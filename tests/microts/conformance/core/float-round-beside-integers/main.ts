// A rounded number has an integer type where the position or the other operand has one.
import { type f64, i32, type u8 } from "@pocketjs/framework/solid/std";

const half = (value: f64): f64 => value / 2;

export function case_position(): i32[] {
  const down: i32 = Math.floor(half(7));
  const up: i32 = -Math.ceil(half(7));
  const level: u8 = Math.round(half(9));
  return [down, up, i32(level)];
}

export function case_operand(): i32 {
  const width: i32 = 10;
  const left: i32 = Math.floor(half(5)) + width * 2;
  return left - Math.trunc(half(-5));
}

export function case_limits(): i32[] {
  const count: i32 = 6;
  const inside: i32 = Math.min(count - 1, Math.max(0, Math.floor(half(40))));
  const outside: i32 = Math.max(0, Math.floor(half(-3)));
  return [inside, outside];
}

export function case_index(): i32 {
  const values: i32[] = [4, 5, 6];
  return values[Math.floor(half(3))]!;
}

export function case_assignment(): i32 {
  let total: i32 = 100;
  total += Math.round(half(5));
  total -= Math.floor(half(5));
  return total;
}
