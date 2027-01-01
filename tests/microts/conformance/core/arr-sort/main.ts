import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Score {
  name: string;
  points: i32;
}

const scores = (): Score[] => [
  { name: "ada", points: 30 },
  { name: "bob", points: 10 },
  { name: "cy", points: 30 },
  { name: "di", points: 20 },
];

export function case_ascending(): i32[] {
  const values: i32[] = [10, 9, 100, -1, 0];
  values.sort((a, b) => a - b);
  return values;
}

export function case_descending(): i32[] {
  const values: i32[] = [3, 1, 2];
  values.sort((a, b) => b - a);
  return values;
}

export function case_floats(): f64[] {
  const values: f64[] = [0.5, -1.25, 0.25, 10];
  values.sort((a, b) => a - b);
  return values;
}

export function case_objects_by_field(): string[] {
  const list = scores();
  list.sort((a, b) => a.points - b.points);
  return list.map((score) => score.name);
}

export function case_stable(): string[] {
  const list = scores();
  list.sort((a, b) => b.points - a.points);
  return list.map((score) => score.name);
}

export function case_two_keys(): string[] {
  const list = scores();
  list.sort((a, b) => {
    if (a.points !== b.points) return b.points - a.points;
    return a.name < b.name ? 1 : -1;
  });
  return list.map((score) => `${score.name}:${score.points}`);
}

export function case_captured_order(): i32[] {
  const rank: i32[] = [2, 0, 1];
  const values: i32[] = [0, 1, 2];
  values.sort((a, b) => rank[a]! - rank[b]!);
  return values;
}

export function case_named_comparator(): i32[] {
  const byLastDigit = (a: i32, b: i32): i32 => (a % 10) - (b % 10);
  const values: i32[] = [19, 21, 35, 40];
  values.sort(byLastDigit);
  return values;
}

export function case_to_sorted(): i32[][] {
  const values: i32[] = [3, 1, 2];
  const sorted = values.toSorted((a, b) => a - b);
  return [values, sorted];
}

export function case_empty_and_single(): i32[][] {
  const none: i32[] = [];
  const one: i32[] = [1];
  none.sort((a, b) => a - b);
  one.sort((a, b) => a - b);
  return [none, one];
}

export function case_by_length(): string[] {
  const words: string[] = ["ccc", "a", "bb", "dd", ""];
  words.sort((a, b) => a.length - b.length);
  return words;
}

export function case_sort_result(): i32 {
  const values: i32[] = [4, 2, 8];
  return values.sort((a, b) => a - b)[0]!;
}
