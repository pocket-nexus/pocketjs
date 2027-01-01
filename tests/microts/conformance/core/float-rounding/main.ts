import { ceil, floor, round, trunc, type f64, type i32 } from "@pocketjs/framework/solid/std";

const samples: f64[] = [2.5, -2.5, 2.4, -2.4, 2.6, -2.6, 0, 3];

export function case_trunc(): i32[] {
  return samples.map((x) => trunc(x));
}

export function case_floor(): i32[] {
  return samples.map((x) => floor(x));
}

export function case_ceil(): i32[] {
  return samples.map((x) => ceil(x));
}

export function case_round_half_up(): i32[] {
  return samples.map((x) => round(x));
}

export function case_math_trunc(): f64[] {
  return samples.map((x) => Math.trunc(x));
}

export function case_math_floor(): f64[] {
  return samples.map((x) => Math.floor(x));
}

export function case_math_ceil(): f64[] {
  return samples.map((x) => Math.ceil(x));
}

export function case_math_round(): f64[] {
  return samples.map((x) => Math.round(x));
}

export function case_round_edges(): f64[] {
  const belowHalf: f64 = 0.49999999999999994;
  const large: f64 = 4503599627370497;
  return [Math.round(belowHalf), Math.round(0.5), Math.round(1.5), Math.round(large), Math.round(-0.5)];
}

export function case_saturation(): i32[] {
  const high: f64 = 1e10;
  const zero: f64 = 0;
  return [floor(high), ceil(-high), round(zero / zero), trunc(1 / zero)];
}

export function case_outside_i32(): f64[] {
  const large: f64 = 12345678901.75;
  return [Math.floor(large), Math.ceil(large), Math.round(large), Math.trunc(-large)];
}

export function case_to_grid(): f64[] {
  const snap = (x: f64): f64 => Math.round(x / 0.25) * 0.25;
  return [snap(0.3), snap(0.4), snap(-0.3), snap(7.9)];
}

export function case_as_index(): string {
  const names: string[] = ["low", "middle", "high"];
  const level: f64 = 0.7;
  return names[floor(level * 3)] ?? "none";
}
