import type { f64, i32 } from "@pocketjs/framework/solid/std";

function identity<T>(value: T): T {
  return value;
}

export function case_identity(): string {
  const n: i32 = 5;
  const x: f64 = 2.5;
  return `${identity(n)} ${identity(x)} ${identity("a")} ${identity(true)}`;
}

export function case_explicit_type_argument(): f64[] {
  return [identity<f64>(3) / 2, identity<f64>(0.5)];
}

function pair<A, B>(first: A, second: B): { first: A; second: B } {
  return { first, second };
}

export function case_pair(): { first: i32; second: string } {
  const n: i32 = 1;
  return pair(n, "one");
}

export function case_pair_of_pairs(): string {
  const n: i32 = 1;
  const nested = pair(pair(n, "a"), pair(true, n + 1));
  return `${nested.first.second}${nested.second.second}${nested.second.first}`;
}

function first<T>(values: readonly T[]): T | undefined {
  return values[0];
}

export function case_first(): string {
  const numbers: i32[] = [7, 8];
  const names: string[] = [];
  return `${first(numbers)} ${first(names)}`;
}

function mapAll<T, U>(values: readonly T[], convert: (value: T) => U): U[] {
  const out: U[] = [];
  for (const value of values) out.push(convert(value));
  return out;
}

export function case_map_all(): string[] {
  const numbers: i32[] = [1, 2];
  const doubled = mapAll(numbers, (n) => n * 2);
  return mapAll(doubled, (n) => `<${n}>`);
}

function partition<T>(values: readonly T[], test: (value: T) => boolean): { yes: T[]; no: T[] } {
  const yes: T[] = [];
  const no: T[] = [];
  for (const value of values) {
    if (test(value)) yes.push(value);
    else no.push(value);
  }
  return { yes, no };
}

export function case_partition(): { yes: i32[]; no: i32[] } {
  const numbers: i32[] = [1, 2, 3, 4];
  return partition(numbers, (n) => n > 2);
}

function largest<T extends { size: i32 }>(items: readonly T[]): T | undefined {
  let best: T | undefined = undefined;
  let size: i32 = -1;
  for (const item of items) {
    if (item.size > size) {
      best = item;
      size = item.size;
    }
  }
  return best;
}

export function case_constraint(): string {
  const files: { size: i32; path: string }[] = [
    { size: 3, path: "a" },
    { size: 9, path: "b" },
  ];
  const crates: { size: i32 }[] = [{ size: 4 }];
  return `${largest(files)?.path} ${largest(crates)?.size}`;
}

function countWhere<T>(values: readonly T[], test: (value: T, index: i32) => boolean): i32 {
  return values.filter(test).length;
}

export function case_generic_calls_intrinsic(): i32[] {
  const numbers: i32[] = [1, 2, 3];
  const names: string[] = ["a", "bb"];
  return [countWhere(numbers, (n) => n !== 2), countWhere(names, (name) => name.length > 1)];
}

function groupSums<K extends string>(keys: readonly K[], rows: readonly { key: K; amount: i32 }[]): i32[] {
  return keys.map((key) => rows.filter((row) => row.key === key).reduce((sum: i32, row) => sum + row.amount, 0));
}

export function case_string_constraint(): i32[] {
  const keys: ("x" | "y")[] = ["x", "y"];
  const rows: { key: "x" | "y"; amount: i32 }[] = [
    { key: "y", amount: 1 },
    { key: "x", amount: 2 },
    { key: "y", amount: 3 },
  ];
  return groupSums(keys, rows);
}

function power<T>(value: T, times: i32, step: (value: T) => T): T {
  return times === 0 ? value : power(step(value), times - 1, step);
}

export function case_generic_recursion(): string {
  const one: i32 = 1;
  return `${power(one, 5, (n) => n * 2)} ${power("", 3, (text) => `${text}*`)}`;
}
