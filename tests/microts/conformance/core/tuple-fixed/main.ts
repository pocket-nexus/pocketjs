import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Vec3 = [f64, f64, f64];
type Pair = [i32, i32];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export function case_literal(): Vec3 {
  return [1, 2.5, -3];
}

export function case_arithmetic(): Vec3 {
  return add([1, 2, 3], [0.5, 0.25, 0.125]);
}

export function case_read_constant_index(): i32 {
  const size: Pair = [320, 240];
  return size[0] - size[1];
}

export function case_read_variable_index(): i32 {
  const sides: [i32, i32, i32, i32] = [1, 2, 3, 4];
  let sum: i32 = 0;
  for (let i: i32 = 0; i < sides.length; i++) sum = sum * 10 + (sides[i] ?? 0);
  return sum;
}

export function case_write(): Pair {
  const pair: Pair = [1, 2];
  pair[0] = 10;
  pair[1] += 5;
  return pair;
}

export function case_for_of(): f64 {
  const point: Vec3 = [1, 2, 4];
  let sum: f64 = 0;
  for (const part of point) sum += part;
  return sum;
}

export function case_methods(): string {
  const point: Vec3 = [1, 2, 4];
  return `${point.length} ${point.map((part) => part * 2).join(" ")} ${point.includes(4)}`;
}

export function case_spread_into_array(): i32[] {
  const pair: Pair = [1, 2];
  return [0, ...pair, 3];
}

export function case_array_of_tuples(): Pair[] {
  const moves: Pair[] = [
    [0, 1],
    [1, 0],
  ];
  moves.push([-1, -1]);
  moves[0]![1] = 9;
  return moves;
}

export function case_destructured(): i32 {
  const pair: Pair = [7, 3];
  const [a, b] = pair;
  return a * 10 + b;
}

export function case_copy_by_literal(): Pair[] {
  const first: Pair = [1, 2];
  const second: Pair = [first[0], first[1]];
  second[0] = 50;
  return [first, second];
}
