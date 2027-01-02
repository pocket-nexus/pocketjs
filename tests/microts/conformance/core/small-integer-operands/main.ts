// Operands, positions and shift counts that are smaller or larger than 32 bits.
import { type i16, type i32, type i64, type i8, type u16, type u32, type u64, type u8, i32 as toI32, u8 as toU8, i64 as toI64, u32 as toU32 } from "@pocketjs/framework/solid/std";

export function case_u8_index(): string {
  const xs = ["a", "b", "c"];
  const i: u8 = 2;
  return xs[i] ?? "-";
}

export function case_u32_index(): i32 {
  const xs: i32[] = [5, 6];
  const i: u32 = 1;
  xs[i] = 9;
  xs[i]! += 1;
  return xs[i]!;
}

export function case_i64_index(): i32 {
  const xs: i32[] = [5, 6];
  const i: i64 = 1;
  return xs[i] ?? 0;
}

export function case_i8_negative_index(): boolean {
  const xs: i32[] = [5, 6];
  const i: i8 = -1;
  return xs[i] === undefined;
}

export function case_u32_out_of_range(): boolean {
  const xs: i32[] = [5];
  const i: u32 = 4_000_000_000;
  return xs[i] === undefined;
}

export function case_i8_arithmetic(): i8[] {
  const a: i8 = 10;
  const b: i8 = -5;
  const s: i8 = a + b;
  const m: i8 = -a;
  return [s, m, a * b, a % b];
}

export function case_u16_arithmetic(): u16[] {
  const a: u16 = 64000;
  const b: u16 = 1000;
  return [a + b, a - b, b * 2];
}

export function case_i16_shift(): i16[] {
  const a: i16 = 0x2001;
  return [a << 1, a >> 1, -a];
}

export function case_u32_arithmetic(): u32[] {
  const a: u32 = 3_000_000_000;
  const b: u32 = 1_000_000_000;
  return [a + b, a - b, a >>> 1, b * 3];
}

export function case_i64_arithmetic(): string[] {
  const a: i64 = 5_000_000_000;
  const b: i64 = 3;
  return [`${a * b}`, `${a + b}`, `${-a - b}`];
}

export function case_u8_compare(): boolean[] {
  const a: u8 = 200;
  const b: u8 = 100;
  return [a > b, a - b > b, a === 200, a < b];
}

export function case_u8_shift_count(): i32 {
  const n: i32 = 1;
  const k: u8 = 5;
  return n << toI32(k);
}

export function case_loop_u8(): i32 {
  let s: i32 = 0;
  for (let i: u8 = 0; i < 10; i++) s += toI32(i);
  return s;
}

export function case_u32_slice(): i32[] {
  const xs: i32[] = [1, 2, 3];
  return xs.slice(toI32(toU32(1)));
}

export function case_bytes(): i32 {
  const b: u8[] = [1, 2, 255];
  let s: i32 = 0;
  for (const x of b) s += toI32(x);
  return s;
}

export function case_bit_and_u8(): u8[] {
  const a: u8 = 0xf0;
  const b: u8 = 0x3c;
  return [a & b, a | b, a ^ b, a >> 2, toU8(toI32(a) << 2)];
}

export function case_u64_text(): string {
  const a: u64 = 9_007_199_254_740_991;
  return `${a}`;
}

export function case_to_i64(): i64 {
  const a: i32 = -5;
  return toI64(a) * 2;
}

export function case_compound(): u8 {
  let a: u8 = 10;
  a *= 3;
  a <<= 1;
  a |= 1;
  return a;
}
