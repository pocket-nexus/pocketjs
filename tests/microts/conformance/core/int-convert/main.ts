import { i8, i16, i32, i64, u8, u16, u32, u64, usize } from "@pocketjs/framework/solid/std";

const big: i32 = 305419896;
const negative: i32 = -2;

export function case_narrow_unsigned(): i32[] {
  return [i32(u8(big)), i32(u16(big)), i32(u8(negative)), i32(u16(negative))];
}

export function case_narrow_signed(): i32[] {
  const x: i32 = 200;
  const y: i32 = 40000;
  return [i32(i8(x)), i32(i16(y)), i32(i8(negative)), i32(i16(big))];
}

export function case_to_unsigned(): u32[] {
  return [u32(negative), u32(big), u32(i32(-2147483648))];
}

export function case_to_signed(): i32[] {
  const high: u32 = 4294967295;
  const half: u32 = 2147483648;
  return [i32(high), i32(half), i32(u32(7))];
}

export function case_widen(): i64[] {
  const byte: i8 = -7;
  const word: u32 = 4294967295;
  return [i64(byte), i64(word), i64(negative)];
}

export function case_i64_to_i32(): i32[] {
  const a: i64 = 4294967301;
  const b: i64 = 3000000000;
  return [i32(a), i32(b), i32(-a)];
}

export function case_u64(): u64[] {
  const word: u32 = 4000000000;
  return [u64(word), u64(big)];
}

export function case_usize(): usize[] {
  const count: i32 = 12;
  return [usize(count), usize(count) * 2];
}

export function case_mixed_operands(): i32 {
  const small: u8 = 250;
  const offset: i32 = -300;
  return i32(small) + offset;
}

export function case_wrap_by_conversion(): i32[] {
  const a: i32 = 200;
  const b: i32 = 100;
  return [i32(u8(a + b)), i32(i8(a + b)), i32(u16(a * b * 10))];
}

export function case_round_trip(): boolean[] {
  const values: i32[] = [-128, -1, 0, 127, 128, 255];
  return values.map((value) => i32(i8(value)) === value);
}

export function case_same_type(): i32 {
  return i32(i32(big));
}
