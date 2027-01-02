import { f32, f64, i8, i32, i64, trunc, u8, u32 } from "@pocketjs/framework/solid/std";

export function case_truncates(): i32[] {
  const values: f64[] = [2.9, -2.9, 0.5, -0.5, 7.0];
  return values.map((value) => i32(value));
}

export function case_saturates_with_fraction(): i32[] {
  const high: f64 = 3000000000.5;
  const low: f64 = -3000000000.5;
  return [i32(high), i32(low)];
}

export function case_saturates_narrow(): i32[] {
  const x: f64 = 300.5;
  const y: f64 = -300.5;
  return [i32(u8(x)), i32(u8(y)), i32(i8(x)), i32(i8(y))];
}

// @differs: the guest takes an integral double for an integer and wraps it; native value 2147483647
export function case_saturates_integral(): i32 {
  const high: f64 = 3000000000;
  return i32(high);
}

export function case_nan_and_infinity(): i32[] {
  const zero: f64 = 0;
  return [i32(zero / zero), i32(1 / zero), i32(-1 / zero)];
}

export function case_unsigned(): u32[] {
  const x: f64 = 3999999999.75;
  const y: f64 = -0.25;
  return [u32(x), u32(y)];
}

export function case_i64(): i64[] {
  const x: f64 = 5000000000.75;
  return [i64(x), i64(-x)];
}

export function case_integer_to_f64(): f64[] {
  const a: i32 = 3;
  const b: u32 = 4294967295;
  return [f64(a) / 2, f64(b) + 0.5, f64(-a)];
}

export function case_integer_to_f32(): f32[] {
  const a: i32 = 5;
  const exact: i32 = 16777216;
  return [f32(a) / 2, f32(exact)];
}

export function case_i32_above_f32_precision(): f32 {
  const odd: i32 = 16777219;
  return f32(odd);
}

export function case_mean_rounded(): i32 {
  const total: i32 = 10;
  const count: i32 = 4;
  return trunc(f64(total) / f64(count));
}

export function case_scale(): i32 {
  const width: i32 = 320;
  const ratio: f64 = 0.75;
  return i32(f64(width) * ratio);
}
