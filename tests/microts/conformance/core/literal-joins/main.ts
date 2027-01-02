// Two literals of one expression have a common type: the numbers and the properties are joined.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const sizes = (wide: boolean): f64[] => {
  const size = wide ? { w: 2.5, h: 1 } : { w: 1, h: 2.5 };
  return [size.w, size.h];
};

const label = (named: boolean): string => {
  const item = named ? { id: 1, name: "a" } : { id: 2 };
  return `${item.id}:${item.name ?? "none"}`;
};

export function case_numbers(): f64[][] {
  return [sizes(true), sizes(false)];
}

export function case_missing_property(): string[] {
  return [label(true), label(false)];
}

export function case_arrays(): f64[] {
  const pick = (first: boolean): f64[] => (first ? [1, 2] : [0.5]);
  return [...pick(true), ...pick(false)];
}

export function case_elements(): f64 {
  const points = [
    { x: 1, y: 2 },
    { x: 0.5, y: 2.5 },
  ];
  let sum: f64 = 0;
  for (const point of points) sum += point.x * point.y;
  return sum;
}

export function case_empty_array(): i32 {
  const choose = (full: boolean): i32[] => (full ? [1, 2, 3] : []);
  const values = choose(false).length === 0 ? [4] : [];
  return choose(true).length + values.length;
}
