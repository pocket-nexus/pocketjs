import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_swap_locals(): i32[] {
  let a: i32 = 1;
  let b: i32 = 2;
  [a, b] = [b, a];
  return [a, b];
}

export function case_fibonacci(): i32 {
  let a: i32 = 0;
  let b: i32 = 1;
  for (let i: i32 = 0; i < 10; i++) [a, b] = [b, a + b];
  return a;
}

export function case_swap_elements(): i32[] {
  const values: i32[] = [1, 2, 3];
  [values[0], values[2]] = [values[2]!, values[0]!];
  return values;
}

export function case_object_pattern(): i32[] {
  const point: Point = { x: 3, y: 4 };
  let x: i32 = 0;
  let y: i32 = 0;
  ({ x, y } = point);
  return [x, y];
}

export function case_rest_of_array(): i32[][] {
  const values: i32[] = [1, 2, 3];
  const [first, ...rest] = values;
  return [[first ?? 0], rest];
}

export function case_rest_of_object(): { y: i32; z: i32 } {
  const source: { x: i32; y: i32; z: i32 } = { x: 1, y: 2, z: 3 };
  const { x, ...rest } = source;
  rest.y += x;
  return rest;
}
