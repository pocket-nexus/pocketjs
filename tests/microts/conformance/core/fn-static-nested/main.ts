// A callback goes through several functions before it is called.
import type { i32 } from "@pocketjs/framework/solid/std";

function repeat(times: i32, action: (index: i32) => void): void {
  for (let i: i32 = 0; i < times; i++) action(i);
}

function twice(action: (index: i32) => void): void {
  repeat(2, action);
  repeat(1, action);
}

export function case_passed_on(): i32[] {
  let calls: i32 = 0;
  let sum: i32 = 0;
  twice((index) => {
    calls += 1;
    sum += index + 1;
  });
  return [calls, sum];
}

function eachCell(width: i32, height: i32, visit: (x: i32, y: i32) => void): void {
  repeat(height, (y) => {
    repeat(width, (x) => {
      visit(x, y);
    });
  });
}

export function case_called_in_a_callback(): i32[] {
  let sum: i32 = 0;
  let last: i32 = 0;
  eachCell(3, 2, (x, y) => {
    sum += 1;
    last = x * 10 + y;
  });
  return [sum, last];
}

function eachBlack(size: i32, visit: (x: i32, y: i32) => void): void {
  eachCell(size, size, (x, y) => {
    if ((x + y) % 2 === 1) visit(x, y);
  });
}

export function case_three_levels(): string {
  let text = "";
  let count: i32 = 0;
  eachBlack(3, (x, y) => {
    count += 1;
    text += `${x}${y} `;
  });
  return `${text}${count}`;
}

export function case_same_function_inside_its_callback(): i32[] {
  let sum: i32 = 0;
  const rows: i32[] = [];
  repeat(3, (outer) => {
    const before = sum;
    repeat(outer, (inner) => {
      sum += inner + 1;
    });
    rows.push(sum - before);
  });
  return [...rows, sum];
}

function transform<T, U>(values: readonly T[], change: (value: T, index: i32) => U): U[] {
  const out: U[] = [];
  repeat(values.length, (index) => {
    out.push(change(values[index]!, index));
  });
  return out;
}

export function case_generic(): string[] {
  let longest: i32 = 0;
  const lengths = transform(["a", "bcd", "ef"], (name, index) => {
    if (name.length > longest) longest = name.length;
    return name.length * 10 + index;
  });
  return transform(lengths, (length) => `${length}/${longest}`);
}

export function case_callback_reads_what_the_outer_one_wrote(): i32[] {
  const seen: i32[] = [];
  let scale: i32 = 1;
  repeat(3, () => {
    scale *= 2;
    repeat(2, (index) => {
      seen.push(scale + index);
    });
  });
  return seen;
}
