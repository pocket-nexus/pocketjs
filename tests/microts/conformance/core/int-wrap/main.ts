import { abs, type i8, type i16, type i32, type i64, type u8, type u16, type u32, type u64 } from "@pocketjs/framework/solid/std";

// @differs: i8 addition wraps; native value -128
export function case_i8_add(): i8 {
  const high: i8 = 127;
  return high + 1;
}

// @differs: i16 multiplication wraps; native value -5536
export function case_i16_multiply(): i16 {
  const x: i16 = 300;
  return x * 200;
}

// @differs: i32 addition wraps; native value -2147483648
export function case_i32_add(): i32 {
  const high: i32 = 2147483647;
  return high + 1;
}

// @differs: i32 multiplication wraps; native value 1410065408
export function case_i32_multiply(): i32 {
  const x: i32 = 100000;
  return x * x;
}

// @differs: the negated minimum wraps to itself; native value -2147483648
export function case_i32_negate_minimum(): i32 {
  const low: i32 = -2147483648;
  return -low;
}

// @differs: the magnitude of the minimum wraps to itself; native value -2147483648
export function case_i32_abs_minimum(): i32 {
  const low: i32 = -2147483648;
  return abs(low);
}

// @differs: i64 multiplication wraps; native value 0
export function case_i64_multiply(): i64 {
  const x: i64 = 4294967296;
  return x * x;
}

// @differs: the sum is above 2^53, which a double rounds; native value 9007199254740993
export function case_i64_above_double_precision(): i64 {
  const x: i64 = 9007199254740991;
  return x + 2;
}

// @differs: u8 addition wraps; native value 44
export function case_u8_add(): u8 {
  const x: u8 = 200;
  return x + 100;
}

// @differs: u16 subtraction below zero wraps; native value 65535
export function case_u16_subtract(): u16 {
  const x: u16 = 0;
  return x - 1;
}

// @differs: u32 subtraction below zero wraps; native value 4294967286
export function case_u32_subtract(): u32 {
  const x: u32 = 10;
  return x - 20;
}

// @native-only: u64 subtraction below zero wraps; native value 18446744073709551615
export function case_u64_subtract(): u64 {
  const x: u64 = 0;
  return x - 1;
}

// @differs: each addition wraps at 8 bits; native value 20
export function case_u8_accumulate(): u8 {
  let sum: u8 = 0;
  for (let i: i32 = 0; i < 3; i++) sum += 92;
  return sum;
}

// @differs: the sum wraps before it is compared, the guest compares 4000000000; native value 5
export function case_i32_maximum_of_sum(): i32 {
  const half: i32 = 2000000000;
  return Math.max(5, half + half) ^ 0;
}
