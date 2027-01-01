// A function keeps its argument in the module or in an object. What is kept is written when the
// name of the caller is not used any more, and it is read at any time.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export const kept: Point[] = [];
export const others: Point[] = [{ x: 100, y: 0 }];
export const probes = ["kept", "others"];

function keep(point: Point): void {
  kept.push(point);
}

function moveKept(): void {
  for (const point of kept) point.x += 1;
}

function moveOthers(): void {
  for (const point of others) point.x += 1;
}

const sumKept = (): i32 => kept.reduce((sum, point) => sum + point.x, 0);

export function case_direct_write_after_the_last_use(): i32 {
  const point: Point = { x: 1, y: 1 };
  keep(point);
  const x = point.x;
  kept[0]!.y = x + 1;
  return x;
}

export function case_call_that_writes_after_the_last_use(): i32[] {
  const point: Point = { x: 5, y: 5 };
  keep(point);
  const x = point.x;
  moveKept();
  return [x, kept[1]!.x];
}

export function case_call_that_reads_while_the_name_is_used(): i32[] {
  const point: Point = { x: 10, y: 0 };
  keep(point);
  const sum = sumKept();
  return [sum, point.x];
}

// The call writes objects of the same type that the module keeps in another variable.
export function case_call_that_writes_another_variable(): i32[] {
  const point: Point = { x: 20, y: 0 };
  keep(point);
  moveOthers();
  return [point.x, others[0]!.x];
}

export function case_call_that_writes_before_the_object_is_kept(): i32 {
  moveKept();
  const point: Point = { x: 30, y: 0 };
  keep(point);
  return point.x;
}

export function case_one_object_in_each_round(): i32[] {
  const seen: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const point: Point = { x: i, y: 0 };
    keep(point);
    seen.push(point.x);
    moveKept();
  }
  return seen;
}

function create(x: i32): Point {
  const point: Point = { x, y: 0 };
  keep(point);
  return point;
}

export function case_returned_name(): i32[] {
  const point = create(50);
  const x = point.x;
  moveKept();
  return [x, kept[kept.length - 1]!.x];
}

class Scene {
  points: Point[] = [];
  steps: i32 = 0;

  add(point: Point): void {
    this.points.push(point);
  }

  step(): void {
    this.steps += 1;
    for (const point of this.points) point.x += this.steps;
  }

  width(): i32 {
    return this.points.reduce((most, point) => (point.x > most ? point.x : most), 0);
  }
}

export function case_field_of_an_instance(): i32[] {
  const scene = new Scene();
  const point: Point = { x: 1, y: 0 };
  scene.add(point);
  const width = scene.width() + point.x;
  scene.step();
  scene.step();
  return [width, scene.width()];
}
