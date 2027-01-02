// Operators between constants: the value is the one the program computes at run time.
import { f64, type i32, type i64, type u16, type u32, type u8 } from "@pocketjs/framework/solid/std";

const KB = 1 << 10;
const MASK = ~0x0f & 0xff;
const LIMIT: f64 = 1e3 / 4;

enum Bits {
  A = 1,
  B = A << 1,
  C = B | A,
  D = ~C & 7,
  E = 2 ** 3,
  F = 17 % 5,
  G = 7 ^ 2,
  H = -1 >>> 28,
  I = +4,
}

export function case_shift(): i32 {
  return KB + (1 << 4) + (-32 >> 2);
}

export function case_mask(): i32 {
  return MASK;
}

export function case_xor(): i32 {
  return 0x0f ^ 0xff;
}

export function case_plus(): i32 {
  return +5 - -3;
}

export function case_remainder(): i32[] {
  return [17 % 5, -17 % 5];
}

export function case_quotient(): f64 {
  return LIMIT;
}

export function case_power(): f64 {
  return 2 ** 10 + 2 ** -1;
}

export function case_enum_members(): i32[] {
  return [Bits.A, Bits.B, Bits.C, Bits.D, Bits.E, Bits.F, Bits.G, Bits.H, Bits.I];
}

export function case_float_remainder(): f64[] {
  const a: f64 = 5.5;
  return [a % 2, -a % 2, 5.5 % 2];
}

export function case_float_power(): f64[] {
  const a: f64 = 9;
  return [a ** 0.5, a ** 2, 2 ** a];
}

export function case_u8(): u8 {
  const a: u8 = 0xff;
  return a;
}

export function case_u16(): u16 {
  const a: u16 = 65_535;
  return a;
}

export function case_u32(): u32 {
  const a: u32 = 0xffff_ffff;
  return a;
}

export function case_i64(): i64 {
  const a: i64 = 9_007_199_254_740_991;
  return a;
}

export function case_negative_zero(): f64[] {
  const z: f64 = -0;
  return [1 / z, z];
}

export function case_bases(): i32[] {
  return [0b1010, 0o17, 0xaB, 1_000];
}

export function case_long_fraction(): f64[] {
  return [0.1 + 0.2, 1e21, 1e-7, 123456789.123456789];
}

export function case_minimum(): i32 {
  const a: i32 = -2147483648;
  return a;
}

export function case_int_by_float_constant(): f64 {
  const n: i32 = 3;
  return f64(n) * 0.5;
}

export function case_const_expression_index(): i32 {
  const xs: i32[] = [1, 2, 3, 4];
  return xs[1 + 1]! + xs[xs.length - 1]!;
}
