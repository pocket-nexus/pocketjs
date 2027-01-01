import { acos, asin, atan, atan2, cos, exp, fixed, log, sin, tan, type f64, type i32 } from "@pocketjs/framework/solid/std";

// The elementary functions may differ in the last digit between engines, so each result is
// rounded to six digits.
const show = (x: f64): string => fixed(x, 6);

export function case_constants(): string[] {
  return [show(Math.PI), show(Math.E), show(Math.SQRT2), show(Math.LN2), show(Math.LN10)];
}

export function case_math_functions(): string[] {
  const x: f64 = 0.75;
  return [Math.sin(x), Math.cos(x), Math.tan(x), Math.asin(x), Math.acos(x), Math.atan(x)].map((y) => show(y));
}

export function case_std_functions(): string[] {
  const x: f64 = 0.75;
  return [show(sin(x)), show(cos(x)), show(tan(x)), show(asin(x)), show(acos(x)), show(atan(x))];
}

export function case_atan2_quadrants(): string[] {
  const one: f64 = 1;
  return [show(atan2(one, 2)), show(atan2(one, -2)), show(Math.atan2(-1, -2)), show(Math.atan2(-1, 2))];
}

export function case_exp_log(): string[] {
  const x: f64 = 2.5;
  return [show(Math.exp(x)), show(exp(-x)), show(Math.log(x)), show(log(x * 4)), show(Math.log2(10)), show(Math.log10(5))];
}

export function case_roots_and_powers(): string[] {
  return [show(Math.cbrt(10)), show(Math.pow(1.5, 2.5)), show(Math.hypot(1.5, 2.5)), show(Math.pow(10, -2.5))];
}

export function case_out_of_domain(): boolean[] {
  const x: f64 = 1.5;
  return [Number.isNaN(Math.asin(x)), Number.isNaN(Math.acos(-x)), Number.isNaN(Math.log(-x))];
}

export function case_circle_points(): string[] {
  const points: string[] = [];
  for (let i: i32 = 0; i < 4; i++) {
    const angle: f64 = (i / 4) * 2 * Math.PI + 0.1;
    points.push(`${fixed(10 * Math.cos(angle), 3)},${fixed(10 * Math.sin(angle), 3)}`);
  }
  return points;
}

export function case_sine_squared_plus_cosine_squared(): boolean {
  let worst: f64 = 0;
  for (let i: i32 = 0; i < 20; i++) {
    const angle: f64 = i / 3;
    const error: f64 = Math.abs(Math.sin(angle) ** 2 + Math.cos(angle) ** 2 - 1);
    worst = Math.max(worst, error);
  }
  return worst < 1e-12;
}
