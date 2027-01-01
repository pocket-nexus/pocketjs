import { f32, f64, fixed, floor, max, sqrt, type i32 } from "@pocketjs/framework/solid/std";

export function case_exact_values(): f32[] {
  const a: f32 = 0.5;
  const b: f32 = 1.25;
  return [a, b, a + b, a * b, a / 2, -b];
}

export function case_inexact_value(): f32 {
  const x: f64 = 0.1;
  return f32(x);
}

// @differs: the sum is rounded to single precision; native value 0.30000001192092896
export function case_inexact_sum(): f32 {
  const a: f32 = 0.1;
  const b: f32 = 0.2;
  return a + b;
}

export function case_inexact_sum_converted(): f32 {
  const a: f32 = 0.1;
  const b: f32 = 0.2;
  return f32(f32(a) + f32(b));
}

// @differs: 2^24 + 1 is not a single precision value; native value 16777216
export function case_integer_precision(): f32 {
  const x: f32 = 16777216;
  return x + 1;
}

export function case_to_f64(): f64[] {
  const x: f64 = 0.1;
  return [f64(f32(x)), f64(f32(0.75))];
}

export function case_rounded_to_digits(): string[] {
  const a: f64 = 0.1;
  const b: f64 = 2.7;
  return [fixed(f32(a), 3), fixed(f32(f32(a) * f32(b)), 4)];
}

export function case_compare(): boolean[] {
  const a: f32 = 1.5;
  const b: f32 = 2.5;
  return [a < b, a === 1.5, a + 1 === b, max(a, b) === b];
}

export function case_functions(): f32[] {
  const four: f32 = 4;
  return [sqrt(four), max(four, 4.5)];
}

export function case_floor(): i32 {
  const x: f32 = 7.75;
  return floor(x);
}

export function case_accumulate(): f32 {
  const steps: f32[] = [0.5, 0.25, 0.125];
  let sum: f32 = 0;
  for (const step of steps) sum += step;
  return sum;
}

export function case_text(): string {
  const x: f32 = 12.5;
  return `${x} ${x * 2}`;
}

// @differs: text has the shortest digits of single precision; native value "0.1"
export function case_inexact_text(): string {
  const x: f64 = 0.1;
  return `${f32(x)}`;
}
