import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Entry = [name: string, count: i32];

export function case_literal(): Entry {
  return ["apples", 3];
}

export function case_read(): string {
  const entry: [string, i32, boolean] = ["a", 2, true];
  return `${entry[0]} ${entry[1]} ${entry[2]}`;
}

export function case_write(): Entry {
  const entry: Entry = ["a", 1];
  entry[0] += "b";
  entry[1] *= 5;
  return entry;
}

export function case_destructured(): string {
  const entry: Entry = ["pears", 4];
  const [name, count] = entry;
  return `${count} ${name}`;
}

export function case_result_pair(): string {
  const divide = (a: i32, b: i32): [f64, boolean] => (b === 0 ? [0, false] : [a / b, true]);
  const [quotient, valid] = divide(7, 2);
  const [, invalid] = divide(1, 0);
  return `${quotient} ${valid} ${invalid}`;
}

export function case_array_of_entries(): string[] {
  const entries: Entry[] = [
    ["a", 1],
    ["b", 2],
  ];
  const out: string[] = [];
  for (const [name, count] of entries) out.push(name.repeat(count));
  return out;
}

export function case_sorted_entries(): Entry[] {
  const entries: Entry[] = [
    ["b", 2],
    ["c", 1],
    ["a", 3],
  ];
  entries.sort((left, right) => left[1] - right[1]);
  return entries;
}

export function case_nested(): [Entry, i32[]] {
  return [["x", 1], [1, 2]];
}

export function case_with_option(): string {
  const entry: [string, i32 | undefined] = ["a", undefined];
  return `${entry[0]} ${entry[1] ?? -1}`;
}
