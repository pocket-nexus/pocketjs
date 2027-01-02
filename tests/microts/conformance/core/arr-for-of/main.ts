import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_scalars(): i32 {
  const values: i32[] = [1, 2, 3];
  let sum: i32 = 0;
  for (const value of values) sum = sum * 10 + value;
  return sum;
}

export function case_strings(): string {
  let text = "";
  for (const word of ["a", "b", "c"]) text += word.toUpperCase();
  return text;
}

export function case_objects(): i32 {
  const points: Point[] = [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ];
  let sum: i32 = 0;
  for (const point of points) sum += point.x * point.y;
  return sum;
}

export function case_destructured_binder(): i32[] {
  const points: Point[] = [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ];
  const out: i32[] = [];
  for (const { x, y } of points) out.push(x * 10 + y);
  return out;
}

export function case_break_and_continue(): i32[] {
  const out: i32[] = [];
  for (const value of [1, 2, 3, 4, 5, 6]) {
    if (value === 2) continue;
    if (value === 5) break;
    out.push(value);
  }
  return out;
}

export function case_empty(): i32 {
  const none: i32[] = [];
  let rounds: i32 = 0;
  for (const value of none) rounds += value + 1;
  return rounds;
}

export function case_reassigned_binder(): i32[] {
  const values: i32[] = [1, 2, 3];
  const out: i32[] = [];
  for (let value of values) {
    value *= 2;
    out.push(value);
  }
  return [...out, ...values];
}

export function case_over_call_result(): i32 {
  let calls: i32 = 0;
  const source = (): i32[] => {
    calls += 1;
    return [1, 2, 3];
  };
  let sum: i32 = 0;
  for (const value of source()) sum += value;
  return sum * 10 + calls;
}

export function case_return_inside(): string {
  const words: string[] = ["a", "bbb", "cc"];
  for (const word of words) if (word.length > 1) return word;
  return "";
}

export function case_keeps_elements(): Point[] {
  const points: Point[] = [
    { x: 1, y: 1 },
    { x: 2, y: 2 },
    { x: 3, y: 3 },
  ];
  const kept: Point[] = [];
  for (const point of points) if (point.x !== 2) kept.push(point);
  return kept;
}

export function case_source_reassigned_inside(): i32[] {
  let values: i32[] = [1, 2];
  const seen: i32[] = [];
  for (const value of values) {
    seen.push(value);
    values = [9, 9, 9];
  }
  return [...seen, ...values];
}
