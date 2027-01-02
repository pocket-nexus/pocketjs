import type { f64 } from "@pocketjs/framework/solid/std";

const text = (x: f64): string => `${x}`;

export function case_integral(): string[] {
  return [text(0), text(1), text(-42), text(123456789), text(100)];
}

export function case_fractions(): string[] {
  return [text(0.5), text(-0.125), text(3.14), text(1.005), text(100.01)];
}

export function case_shortest_round_trip(): string[] {
  const third: f64 = 1 / 3;
  return [text(0.1), text(0.1 + 0.2), text(third), text(2 / 3)];
}

export function case_exponent_thresholds(): string[] {
  return [text(1e20), text(1e21), text(123456789012345680000), text(1.5e300), text(0.000001), text(0.0000001), text(1.25e-9)];
}

export function case_concatenation(): string {
  const x: f64 = 2.5;
  return "x=" + x + ";" + -x;
}

export function case_string_function(): string[] {
  const x: f64 = 7;
  return [String(x), String(x / 2), x.toString()];
}

export function case_in_array_join(): string {
  const values: f64[] = [1, 1.5, -2.25, 1e21];
  return values.join(" ");
}

export function case_large_integers(): string[] {
  return [text(9007199254740991), text(9007199254740992), text(-4294967296)];
}
