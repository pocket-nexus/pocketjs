// A write at the length adds one element.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_empty_array(): string[] {
  const names: string[] = [];
  names[0] = "first";
  return names;
}

export function case_at_length_in_loop(): i32[] {
  const squares: i32[] = [];
  for (let i: i32 = 0; i < 4; i++) squares[squares.length] = i * i;
  return squares;
}

export function case_loop_index(): i32[] {
  const source: i32[] = [3, 1, 2];
  const target: i32[] = [];
  for (let i: i32 = 0; i < source.length; i++) target[i] = source[i]! * 2;
  return target;
}

export function case_overwrite_then_append(): i32[] {
  const values: i32[] = [1, 2];
  for (let i: i32 = 1; i < 4; i++) values[i] = i * 10;
  return values;
}

export function case_objects(): Point[] {
  const points: Point[] = [];
  points[0] = { x: 1, y: 2 };
  points[1] = { x: 3, y: 4 };
  points[1]!.y = 5;
  return points;
}

export function case_row_then_cells(): i32[][] {
  const grid: i32[][] = [];
  for (let y: i32 = 0; y < 2; y++) {
    grid[y] = [];
    for (let x: i32 = 0; x < 3; x++) grid[y]![x] = y * 3 + x;
  }
  return grid;
}

export function case_field(): { log: string[] } {
  const state: { log: string[] } = { log: ["a"] };
  state.log[state.log.length] = "b";
  return state;
}

export function case_parameter(): i32[] {
  const append = (into: i32[], value: i32): void => {
    into[into.length] = value;
  };
  const values: i32[] = [];
  append(values, 7);
  append(values, 8);
  return [values.length, ...values];
}

export function case_value_of_the_assignment(): i32[] {
  const values: i32[] = [];
  const written = (values[0] = 6);
  return [written, ...values];
}
