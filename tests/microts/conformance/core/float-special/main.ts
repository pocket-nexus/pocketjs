import type { f64 } from "@pocketjs/framework/solid/std";

const zero: f64 = 0;
const nan: f64 = zero / zero;
const infinity: f64 = 1 / zero;

export function case_values(): f64[] {
  return [nan, infinity, -infinity];
}

export function case_constants(): f64[] {
  return [NaN, Infinity, -Infinity];
}

export function case_nan_compares(): boolean[] {
  return [nan === nan, nan !== nan, nan < 1, nan > 1, nan <= nan];
}

export function case_predicates(): boolean[] {
  return [
    Number.isNaN(nan),
    Number.isNaN(1.5),
    Number.isFinite(infinity),
    Number.isFinite(-1.5),
    Number.isFinite(nan),
    Number.isInteger(4.0 * 0.5),
    Number.isInteger(0.5),
    Number.isInteger(infinity),
  ];
}

export function case_propagation(): f64[] {
  return [nan + 1, infinity - infinity, infinity * zero, infinity + 1, 5 / infinity];
}

export function case_negative_zero(): boolean[] {
  const negative: f64 = -zero;
  return [negative === zero, 1 / negative === -infinity, 1 / (negative + zero) === infinity];
}

export function case_min_max_with_nan(): f64[] {
  return [Math.min(nan, 1), Math.max(1, nan), Math.min(infinity, 2), Math.max(-infinity, -3)];
}

export function case_largest_and_smallest(): f64[] {
  const largest: f64 = 1.7976931348623157e308;
  const smallest: f64 = 5e-324;
  return [largest, largest * 2, smallest, smallest / 2];
}

export function case_remainder(): f64[] {
  return [5 % zero, infinity % 2, 5 % infinity];
}

export function case_text(): string {
  return `${nan} ${infinity} ${-infinity} ${-zero}`;
}

export function case_index_of_nan(): boolean[] {
  const values: f64[] = [1, nan, 2];
  return [values.includes(nan), values.indexOf(nan) === -1];
}
