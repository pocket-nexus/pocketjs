import { abs, clamp, exp, hypot, log, max, min, pow, sqrt, type f64 } from "@pocketjs/framework/solid/std";

export function case_sqrt(): f64[] {
  return [Math.sqrt(144), Math.sqrt(2), sqrt(0.25), Math.sqrt(0)];
}

export function case_sqrt_of_negative(): boolean {
  const x: f64 = -1;
  return Number.isNaN(Math.sqrt(x));
}

export function case_cbrt(): f64[] {
  return [Math.cbrt(27), Math.cbrt(-8), Math.cbrt(0)];
}

export function case_pow(): f64[] {
  const two: f64 = 2;
  return [Math.pow(2, 10), pow(two, -1), Math.pow(9, 0.5), pow(two, 0)];
}

export function case_hypot(): f64[] {
  const three: f64 = 3;
  return [Math.hypot(3, 4), hypot(three, 4), Math.hypot(0, -2.5)];
}

export function case_exponential_identities(): f64[] {
  const zero: f64 = 0;
  const one: f64 = 1;
  return [Math.exp(0), Math.log(1), exp(zero), log(one)];
}

export function case_log_of_zero(): f64[] {
  const zero: f64 = 0;
  return [Math.log(zero), Math.exp(-1 / zero)];
}

export function case_exact_logarithms(): f64[] {
  return [Math.log2(8), Math.log2(0.25), Math.log2(1), Math.log10(1), Math.log10(100)];
}

export function case_abs_sign(): f64[] {
  const x: f64 = -2.5;
  return [Math.abs(x), abs(x), Math.sign(x), Math.sign(2.5), Math.sign(0)];
}

export function case_min_max(): f64[] {
  const x: f64 = -2.5;
  const y: f64 = 1.25;
  return [Math.min(x, y), Math.max(x, y), min(x, y), max(x, 0)];
}

export function case_clamp(): f64[] {
  const unit = (x: f64): f64 => clamp(x, 0, 1);
  return [unit(-0.5), unit(0.5), unit(1.5)];
}

export function case_zero_angles(): f64[] {
  const zero: f64 = 0;
  return [Math.sin(zero), Math.cos(zero), Math.tan(zero), Math.asin(zero), Math.acos(1), Math.atan(zero), Math.atan2(0, 1)];
}

export function case_lerp(): f64[] {
  const lerp = (a: f64, b: f64, t: f64): f64 => a + (b - a) * t;
  return [lerp(0, 10, 0.25), lerp(-4, 4, 0.5), lerp(1, 2, 1)];
}

export function case_distance(): f64 {
  const dx: f64 = 1.5;
  const dy: f64 = 2;
  return Math.sqrt(dx * dx + dy * dy);
}
