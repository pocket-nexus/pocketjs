import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Rect {
  x: i32;
  y: i32;
  size: { w: i32; h: i32 };
  label?: string;
}

const rect: Rect = { x: 1, y: 2, size: { w: 30, h: 40 } };

export function case_object(): i32 {
  const { x, y } = rect;
  return x * 10 + y;
}

export function case_renamed(): i32 {
  const { x: left, y: top } = rect;
  return left - top;
}

export function case_nested(): i32 {
  const {
    size: { w, h },
  } = rect;
  return w * h;
}

export function case_default_value(): string[] {
  const { label = "none" } = rect;
  const { label: given = "none" }: Rect = { ...rect, label: "title" };
  return [label, given];
}

export function case_array(): (i32 | undefined)[] {
  const values: i32[] = [7, 8];
  const [first, second, third] = values;
  return [first, second, third];
}

export function case_array_skips_and_defaults(): i32[] {
  const values: i32[] = [7, 8, 9];
  const [, middle = 0, , beyond = -1] = values;
  return [middle, beyond];
}

export function case_parameter(): i32 {
  const area = ({ size }: Rect): i32 => size.w * size.h;
  return area(rect);
}

export function case_parameter_in_callback(): string[] {
  const rects: Rect[] = [rect, { ...rect, x: 5, label: "b" }];
  return rects.map(({ x, label }) => `${x}${label ?? "-"}`);
}

export function case_result_object(): f64 {
  const stats = (values: readonly i32[]): { sum: i32; count: i32 } => {
    let sum: i32 = 0;
    for (const value of values) sum += value;
    return { sum, count: values.length };
  };
  const { sum, count } = stats([1, 2, 6]);
  return sum / count;
}

export function case_mutable_bindings(): i32[] {
  let { x, y } = rect;
  x += 100;
  y = x;
  return [x, y, rect.x, rect.y];
}
