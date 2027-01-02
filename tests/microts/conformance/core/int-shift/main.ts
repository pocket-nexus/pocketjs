import { u8, u32, type i32, type i64, type u16 } from "@pocketjs/framework/solid/std";

export function case_left(): i32[] {
  const one: i32 = 1;
  return [one << 0, one << 4, one << 30, 3 << 2, -3 << 2];
}

export function case_left_into_sign(): i32 {
  const one: i32 = 1;
  return one << 31;
}

export function case_right_arithmetic(): i32[] {
  const a: i32 = 1000;
  const b: i32 = -1000;
  return [a >> 3, b >> 3, b >> 31, -1 >> 5];
}

export function case_right_logical(): u32[] {
  const high: u32 = 4026531840;
  const all: u32 = 4294967295;
  return [high >>> 28, all >>> 1, all >>> 31, high >>> 0];
}

export function case_logical_of_negative(): u32 {
  const n: i32 = -16;
  return u32(n) >>> 28;
}

export function case_count_modulo_width(): i32[] {
  const one: i32 = 1;
  const count: i32 = 33;
  return [one << count, 256 >> count, one << (count + 1)];
}

export function case_u8_truncated(): u8 {
  const x: u8 = 0b10110101;
  return u8(x << 2);
}

export function case_compound(): i32 {
  let x: i32 = 1;
  x <<= 10;
  x >>= 3;
  x <<= 1;
  return x;
}

export function case_compound_logical(): u32 {
  let x: u32 = 0x80000000;
  x >>>= 4;
  x >>>= 1;
  return x;
}

export function case_pack_and_unpack(): i32[] {
  const r: i32 = 18;
  const g: i32 = 52;
  const b: i32 = 86;
  const packed: i32 = (r << 16) | (g << 8) | b;
  return [packed, (packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff];
}

export function case_rgb565(): u16 {
  const r: u16 = 31;
  const g: u16 = 32;
  const b: u16 = 5;
  return (r << 11) | (g << 5) | b;
}

// @differs: the guest shifts 32 bits; native value 1099511627776
export function case_i64_left(): i64 {
  const one: i64 = 1;
  return one << 40;
}
