// Functions that the entry module exports have parameters, and the program calls them too.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

export interface Point { x: i32; y: i32 }

export type Mode = "on" | "off";
export type Shape = { kind: "dot"; at: Point } | { kind: "line"; points: Point[] };

export let moves: i32 = 0;
export const origin: Point = { x: 0, y: 0 };

export function move(point: Point, by: i32 = 1): void {
  point.x += by;
  moves++;
}

export function append(points: Point[], x: i32): i32 {
  points.push({ x, y: x });
  return points.length;
}

export function reset(point: Point | undefined): boolean {
  if (point === undefined) return false;
  point.x = 0;
  return true;
}

export function first(points: Point[]): Point {
  return points[0]!;
}

export function grow(shape: Shape): void {
  if (shape.kind === "dot") shape.at.x++; else shape.points.push({ x: 0, y: 0 });
}

export function swap(pair: [i32, i32]): void {
  [pair[0], pair[1]] = [pair[1], pair[0]];
}

export const label = (mode: Mode, size: f64): string => `${mode}:${size}`;

export const each = (points: readonly Point[], visit: (point: Point) => void): void => {
  for (const point of points) visit(point);
};

export const last = <T,>(items: readonly T[]): T | undefined => items[items.length - 1];

export class Pen {
  ink: i32 = 3;

  draw(shape: Shape): i32 {
    this.ink--;
    grow(shape);
    return this.ink;
  }
}

export function case_written_object(): Point {
  const p: Point = { x: 1, y: 2 };
  move(p);
  move(p, 5);
  return p;
}

export function case_written_array(): i32 {
  const ps: Point[] = [];
  append(ps, 1);
  return append(ps, 2) * 10 + ps[1]!.y;
}

export function case_written_optional(): boolean[] {
  const p: Point = { x: 4, y: 0 };
  return [reset(p), reset(undefined), p.x === 0];
}

export function case_returned_place(): i32 {
  const ps: Point[] = [{ x: 1, y: 1 }];
  first(ps).x = 9;
  return ps[0]!.x;
}

export function case_written_union(): Shape[] {
  const a: Shape = { kind: "dot", at: { x: 1, y: 1 } };
  const b: Shape = { kind: "line", points: [] };
  grow(a);
  grow(b);
  return [a, b];
}

export function case_written_tuple(): i32[] {
  const t: [i32, i32] = [1, 2];
  swap(t);
  return [...t];
}

export function case_scalars(): string {
  return label("on", 1.5);
}

export function case_callback(): i32 {
  const ps: Point[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
  each(ps, (p) => { p.x = p.y * 10; });
  return ps[0]!.x + ps[1]!.x;
}

export function case_generic(): string {
  return `${last([1, 2])} ${last(["a"])} ${last<i32>([])}`;
}

export function case_class(): i32 {
  const pen = new Pen();
  const s: Shape = { kind: "line", points: [] };
  pen.draw(s);
  return pen.draw(s) * 10 + s.points.length;
}

export function case_state(): i32 {
  moves = 0;
  move({ x: 1, y: 1 });
  return moves + origin.x;
}
