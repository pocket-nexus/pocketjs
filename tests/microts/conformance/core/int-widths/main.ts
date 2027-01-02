import { u32, type i8, type i16, type i64, type u8, type u16, type u64, type usize } from "@pocketjs/framework/solid/std";

export function case_i8(): i8[] {
  const low: i8 = -128;
  const high: i8 = 127;
  return [low, high, low + high, high - 27, low + 28];
}

export function case_i16(): i16[] {
  const low: i16 = -32768;
  const high: i16 = 32767;
  const small: i16 = 181;
  return [low, high, low + high, small * small];
}

export function case_i64(): i64[] {
  const million: i64 = 1000000;
  const big: i64 = 9007199254740991;
  return [million * million, big, -big, big - million, million * -3];
}

export function case_u8(): u8[] {
  const high: u8 = 255;
  const ten: u8 = 10;
  return [high, high - 5, ten * 25, ten - 10];
}

export function case_u16(): u16[] {
  const high: u16 = 65535;
  const side: u16 = 255;
  return [high, side * side, high - side];
}

export function case_u32(): u32[] {
  const high: u32 = 4294967295;
  const half: u32 = 2147483648;
  return [high, half, high - half, half + 1000];
}

export function case_u64(): u64[] {
  const big: u64 = 9007199254740991;
  const step: u64 = 4294967296;
  return [big, step * 2, big - step];
}

export function case_usize(): usize[] {
  const size: usize = 1024;
  return [size, size * size, size - 24];
}

export function case_sum_of_bytes(): u32 {
  const bytes: u8[] = [250, 250, 250, 250];
  let sum: u32 = 0;
  for (const byte of bytes) sum += u32(byte);
  return sum;
}
