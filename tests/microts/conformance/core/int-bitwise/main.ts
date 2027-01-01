import { u8, u32, type i32, type i64, type u16 } from "@pocketjs/framework/solid/std";

export function case_and_or_xor(): i32[] {
  const a: i32 = 0b1100;
  const b: i32 = 0b1010;
  return [a & b, a | b, a ^ b];
}

export function case_negative_operands(): i32[] {
  const a: i32 = -1;
  const b: i32 = 0xff;
  return [a & b, a | b, a ^ b, -256 | b];
}

export function case_not(): i32[] {
  const a: i32 = 5;
  const b: i32 = -1;
  return [~a, ~b, ~~a];
}

export function case_not_u8(): u8 {
  const mask: u8 = 0b00001111;
  return u8(~mask);
}

export function case_u32_high_bit(): u32[] {
  const a: u32 = 0xf0f0f0f0;
  const b: u32 = 0xff00ff00;
  return [u32(a & b), u32(a | b), u32(a ^ b), u32(~a)];
}

// @differs: the guest yields a signed 32-bit number; native value 4042322160
export function case_u32_high_bit_without_conversion(): u32 {
  const a: u32 = 0xf0f0f0f0;
  return a | 0;
}

export function case_compound(): i32 {
  let flags: i32 = 0;
  flags |= 0b0001;
  flags |= 0b0100;
  flags ^= 0b0101;
  flags |= 0b1110;
  flags &= 0b0110;
  return flags;
}

export function case_flag_tests(): boolean[] {
  const LEFT: i32 = 1;
  const RIGHT: i32 = 2;
  const FIRE: i32 = 4;
  const held: i32 = LEFT | FIRE;
  return [(held & LEFT) !== 0, (held & RIGHT) !== 0, (held & FIRE) === FIRE];
}

export function case_u16(): u16 {
  const value: u16 = 0xabcd;
  return value & 0x0ff0;
}

export function case_i64_small(): i64 {
  const value: i64 = 0x12345;
  return (value & 0xfff) | 0x1000;
}

// @differs: the guest keeps 32 bits; native value 4294967296
export function case_i64_high_bits(): i64 {
  const value: i64 = 4294967297;
  const mask: i64 = 8589934590;
  return value & mask;
}

export function case_swap_by_xor(): i32[] {
  let a: i32 = 12;
  let b: i32 = 99;
  a ^= b;
  b ^= a;
  a ^= b;
  return [a, b];
}
