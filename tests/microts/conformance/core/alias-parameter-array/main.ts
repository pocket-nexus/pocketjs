import type { i32 } from "@pocketjs/framework/solid/std";

function appendTwice(values: i32[], value: i32): void {
  values.push(value);
  values.push(value);
}

function appendRange(values: i32[], count: i32): void {
  for (let i: i32 = 0; i < count; i++) appendTwice(values, i);
}

export function case_one_call(): i32[] {
  const values: i32[] = [];
  appendTwice(values, 4);
  return values;
}

export function case_two_calls(): i32[] {
  const values: i32[] = [9];
  appendRange(values, 2);
  return values;
}

function swap(values: i32[], a: i32, b: i32): void {
  const first = values[a]!;
  values[a] = values[b]!;
  values[b] = first;
}

function permute(values: i32[], at: i32, out: string[]): void {
  if (at === values.length) {
    out.push(values.join(""));
    return;
  }
  for (let i: i32 = at; i < values.length; i++) {
    swap(values, at, i);
    permute(values, at + 1, out);
    swap(values, at, i);
  }
}

export function case_recursion(): string[] {
  const values: i32[] = [1, 2, 3];
  const out: string[] = [];
  permute(values, 0, out);
  return [...out, values.join("")];
}

export function case_row_as_argument(): i32[][] {
  const grid: i32[][] = [[1, 2], [3, 4]];
  swap(grid[1]!, 0, 1);
  return grid;
}

export function case_field_as_argument(): { queue: i32[] } {
  const state: { queue: i32[] } = { queue: [] };
  appendTwice(state.queue, 1);
  return state;
}

export function case_emptied(): i32[] {
  const drain = (values: i32[]): i32 => {
    let sum: i32 = 0;
    while (values.length > 0) sum += values.pop() ?? 0;
    return sum;
  };
  const values: i32[] = [1, 2, 3];
  return [drain(values), values.length];
}

export function case_sorted_in_place(): i32[] {
  const order = (values: i32[]): void => {
    values.sort((a, b) => a - b);
    values.reverse();
  };
  const values: i32[] = [2, 3, 1];
  order(values);
  return values;
}

export let shared: i32[] = [];
export const probes = ["shared"];

export function case_module_variable_as_argument(): void {
  appendRange(shared, 1);
  swap(shared, 0, 1);
  appendTwice(shared, shared.length);
}
