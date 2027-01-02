import { f64, fixed, type i32 } from "@pocketjs/framework/solid/std";

export function case_fixed(): string[] {
  const x: f64 = 3.14159;
  return [fixed(x, 0), fixed(x, 1), fixed(x, 2), fixed(x, 4), fixed(x, 8)];
}

export function case_method(): string[] {
  const x: f64 = 3.14159;
  return [x.toFixed(2), (-x).toFixed(3), x.toFixed(0)];
}

export function case_method_without_argument(): string {
  const x: f64 = 9.75;
  return x.toFixed();
}

export function case_half_cases(): string[] {
  return [fixed(0.5, 0), fixed(1.5, 0), fixed(2.5, 0), fixed(-0.5, 0), fixed(1.005, 2), fixed(1.45, 1), fixed(0.125, 2)];
}

export function case_padding_zeros(): string[] {
  return [fixed(2.0, 2), fixed(0.0, 3), fixed(1e-7, 2), fixed(1000000.0, 1)];
}

export function case_negative_rounds_to_zero(): string {
  const x: f64 = -0.001;
  return fixed(x, 2);
}

export function case_large(): string[] {
  return [fixed(1e20, 2), fixed(1e21, 2), fixed(123456789.987, 2)];
}

export function case_special(): string[] {
  const zero: f64 = 0;
  return [fixed(zero / zero, 2), fixed(1 / zero, 2), fixed(-1 / zero, 0)];
}

export function case_digits_from_variable(): string[] {
  const out: string[] = [];
  const x: f64 = 2 / 3;
  for (let digits: i32 = 0; digits < 4; digits++) out.push(fixed(x, digits));
  return out;
}

export function case_price(): string {
  const cents: i32 = 1999;
  return `$${fixed(f64(cents) / 100, 2)}`;
}
