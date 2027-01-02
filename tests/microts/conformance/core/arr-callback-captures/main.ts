import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const values: i32[] = [1, 2, 3, 4];

export function case_immutable_scalar(): i32[] {
  const offset: i32 = 100;
  return values.map((value) => value + offset);
}

export function case_immutable_string(): string[] {
  const prefix = "n" + values.length;
  return values.map((value) => `${prefix}:${value}`);
}

export function case_immutable_array(): i32[] {
  const weights: i32[] = [10, 20, 30, 40];
  return values.map((value, index) => value * (weights[index] ?? 0));
}

export function case_immutable_object(): Point[] {
  const origin: Point = { x: 5, y: -5 };
  return values.map((value) => ({ x: origin.x + value, y: origin.y }));
}

export function case_parameter(): i32[] {
  const scale = (factor: i32): i32[] => values.map((value) => value * factor);
  return [...scale(2), ...scale(-1)];
}

export function case_for_each_accumulates_a_scalar(): i32 {
  let sum: i32 = 0;
  values.forEach((value) => {
    sum += value;
  });
  return sum;
}

export function case_for_each_accumulates_a_string(): string {
  let text = "";
  values.forEach((value, index) => {
    if (index > 0) text += ",";
    text += value;
  });
  return text;
}

export function case_for_each_pushes(): i32[] {
  const out: i32[] = [];
  values.forEach((value) => {
    out.push(value);
    out.push(-value);
  });
  return out;
}

export function case_for_each_writes_two_locals(): i32[] {
  let even: i32 = 0;
  let odd: i32 = 0;
  values.forEach((value) => {
    if (value % 2 === 0) even += value;
    else odd += value;
  });
  return [even, odd];
}

export function case_for_each_early_return(): i32[] {
  const out: i32[] = [];
  values.forEach((value) => {
    if (value === 2) return;
    out.push(value);
  });
  return out;
}

export function case_for_each_updates_an_object(): Point {
  const bounds: Point = { x: 0, y: 0 };
  values.forEach((value) => {
    bounds.x += value;
    bounds.y = value;
  });
  return bounds;
}

export function case_map_with_running_total(): i32[] {
  let total: i32 = 0;
  return values.map((value) => {
    total += value;
    return total;
  });
}

export function case_filter_remembers_the_previous(): i32[] {
  const runs: i32[] = [1, 1, 2, 2, 2, 1];
  let previous: i32 = 0;
  return runs.filter((value) => {
    const fresh = value !== previous;
    previous = value;
    return fresh;
  });
}

export function case_nested_callbacks(): i32 {
  let count: i32 = 0;
  values.forEach((a) => {
    values.forEach((b) => {
      if (a < b) count += a * b;
    });
  });
  return count;
}

export function case_read_after_assignment(): i32[] {
  let factor: i32 = 2;
  const first = values.map((value) => value * factor);
  factor = 3;
  const second = values.map((value) => value * factor);
  return [...first, ...second];
}
