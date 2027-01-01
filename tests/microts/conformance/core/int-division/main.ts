import { f64, idiv, imod, type i32, type u8, type u32 } from "@pocketjs/framework/solid/std";

export function case_idiv_signs(): i32[] {
  const a: i32 = 17;
  const b: i32 = 5;
  return [idiv(a, b), idiv(-a, b), idiv(a, -b), idiv(-a, -b)];
}

export function case_imod_signs(): i32[] {
  const a: i32 = 17;
  const b: i32 = 5;
  return [imod(a, b), imod(-a, b), imod(a, -b), imod(-a, -b)];
}

export function case_percent_is_imod(): i32[] {
  const a: i32 = -17;
  return [a % 5, 17 % 5, a % -5, 20 % 5];
}

export function case_divisor_zero(): i32[] {
  const a: i32 = 9;
  const zero: i32 = 0;
  return [idiv(a, zero), idiv(-a, zero), imod(a, zero)];
}

// @differs: the guest gives NaN; native value 0
export function case_percent_zero(): i32 {
  const a: i32 = 9;
  const zero: i32 = 0;
  return a % zero;
}

export function case_zero_dividend(): i32[] {
  const zero: i32 = 0;
  return [idiv(zero, 7), imod(zero, 7), idiv(zero, -7)];
}

// @differs: the quotient does not fit; native value -2147483648
export function case_minimum_by_minus_one(): i32 {
  const low: i32 = -2147483648;
  return idiv(low, -1);
}

export function case_unsigned(): u32[] {
  const a: u32 = 4294967295;
  return [idiv(a, 2), imod(a, 10), idiv(a, 65536)];
}

export function case_bytes(): u8[] {
  const a: u8 = 250;
  const b: u8 = 7;
  return [idiv(a, b), imod(a, b), a % b];
}

export function case_slash_is_float_division(): f64[] {
  const a: i32 = 7;
  const b: i32 = 2;
  return [a / b, b / 8, -a / b, a / 1];
}

export function case_average(): f64 {
  const scores: i32[] = [90, 85, 77];
  let sum: i32 = 0;
  for (const score of scores) sum += score;
  return sum / scores.length;
}

export function case_quotient_and_remainder_rebuild(): boolean {
  let ok = true;
  for (let a: i32 = -12; a <= 12; a++) {
    for (let b: i32 = -5; b <= 5; b++) {
      if (b !== 0 && idiv(a, b) * b + imod(a, b) !== a) ok = false;
    }
  }
  return ok;
}

export function case_wrap_index(): i32[] {
  const count: i32 = 4;
  const wrap = (i: i32): i32 => imod(imod(i, count) + count, count);
  return [wrap(-1), wrap(-4), wrap(5), wrap(3)];
}

export function case_percentage(): f64 {
  const done: i32 = 3;
  const total: i32 = 8;
  return (f64(done) / f64(total)) * 100;
}
