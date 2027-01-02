import { equals, type f64, type i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
  label?: string;
}

type Shape = { kind: "dot"; at: Point } | { kind: "line"; length: f64 };

export function case_scalars(): boolean[] {
  const a: i32 = 3;
  return [equals(a, 3), equals(a, 4), equals("a", "a"), equals(true, false)];
}

export function case_objects(): boolean[] {
  const a: Point = { x: 1, y: 2 };
  const b: Point = { y: 2, x: 1 };
  const c: Point = { x: 1, y: 3 };
  return [equals(a, b), equals(a, c), equals(a, a)];
}

export function case_optional_field(): boolean[] {
  const a: Point = { x: 1, y: 2, label: "p" };
  const b: Point = { x: 1, y: 2 };
  return [equals(a, b), equals(a, { ...b, label: "p" })];
}

export function case_arrays(): boolean[] {
  const a: i32[] = [1, 2];
  const same: i32[] = [1, 2];
  const swapped: i32[] = [2, 1];
  const shorter: i32[] = [1];
  const none: i32[] = [];
  const empty: i32[] = [];
  return [equals(a, same), equals(a, swapped), equals(a, shorter), equals(none, empty)];
}

export function case_nested(): boolean[] {
  const a: Point[][] = [[{ x: 1, y: 1 }], []];
  const b: Point[][] = [[{ x: 1, y: 1 }], []];
  const c: Point[][] = [[{ x: 1, y: 2 }], []];
  return [equals(a, b), equals(a, c)];
}

export function case_unions(): boolean[] {
  const dot: Shape = { kind: "dot", at: { x: 0, y: 0 } };
  const line: Shape = { kind: "line", length: 1.5 };
  const sameLine: Shape = { kind: "line", length: 1.5 };
  const test = (a: Shape, b: Shape): boolean => equals(a, b);
  return [test(dot, line), test(line, sameLine), test(line, { kind: "line", length: 2 })];
}

export function case_options(): boolean[] {
  const test = (a: i32 | undefined, b: i32 | undefined): boolean => equals(a, b);
  return [test(undefined, undefined), test(0, undefined), test(2, 2)];
}

export function case_tuples(): boolean[] {
  const a: [i32, string] = [1, "a"];
  const b: [i32, string] = [1, "a"];
  const c: [i32, string] = [1, "b"];
  return [equals(a, b), equals(a, c)];
}

export function case_find_by_value(): i32 {
  const points: Point[] = [
    { x: 1, y: 1 },
    { x: 2, y: 5 },
  ];
  const wanted: Point = { x: 2, y: 5 };
  return points.findIndex((point) => equals(point, wanted));
}
