import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_operators(): f64[] {
  const a: f64 = 7.5;
  const b: f64 = 2.5;
  return [a + b, a - b, a * b, a / b, -a];
}

export function case_inexact_sum(): f64[] {
  const a: f64 = 0.1;
  const b: f64 = 0.2;
  return [a + b, a * 3, 1 - 0.9];
}

export function case_remainder(): f64[] {
  const a: f64 = 7.5;
  return [a % 2, -a % 2, a % -2, 5.25 % 0.5, a % 7.5];
}

export function case_integral_literals(): f64[] {
  const two: f64 = 2;
  const list: f64[] = [1, 2.5, 3];
  return [two / 4, two * 3, ...list];
}

export function case_compound(): f64 {
  let x: f64 = 10;
  x += 0.5;
  x *= 2;
  x -= 1;
  x /= 8;
  x %= 2;
  return x;
}

export function case_compare(): boolean[] {
  const a: f64 = 0.1;
  const b: f64 = 0.3;
  return [a < b, a + 0.2 === b, a + 0.2 > b, b >= 0.3, a !== b];
}

export function case_power_operator(): f64[] {
  const two: f64 = 2;
  const half: f64 = 0.5;
  return [two ** 10, two ** -2, half ** 3, two ** 3 ** 2, (-two) ** 3];
}

export function case_horner(): f64[] {
  const polynomial = (x: f64): f64 => ((2 * x - 3) * x + 0.5) * x - 1;
  return [polynomial(0), polynomial(1), polynomial(-2), polynomial(0.5)];
}

export function case_repeated_addition(): f64 {
  let sum: f64 = 0;
  for (let i: i32 = 0; i < 10; i++) sum += 0.1;
  return sum;
}

export function case_newton_square_root(): f64 {
  const target: f64 = 2;
  let x: f64 = 1;
  for (let i: i32 = 0; i < 6; i++) x = (x + target / x) / 2;
  return x;
}

export function case_increment(): f64 {
  let x: f64 = 0.25;
  x++;
  x++;
  x--;
  return x;
}
