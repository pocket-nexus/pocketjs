// An object gets a second name and is written after one of the names was used for the last
// time. Each function is the legal form of `negative/core/alias-<name>.ts`.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}

const units = (): Unit[] => [
  { name: "a", at: { x: 1, y: 1 } },
  { name: "b", at: { x: 2, y: 2 } },
];

export function case_assignment(): Point {
  const current: Point = { x: 1, y: 2 };
  let saved: Point = { x: 0, y: 0 };
  const before = saved.x + current.x;
  saved = current;
  saved.x = 5 + before;
  return saved;
}

export function case_argument(): Point[] {
  const add = (list: Point[], point: Point): void => {
    list.push(point);
  };
  const list: Point[] = [];
  const point: Point = { x: 1, y: 2 };
  point.y = 3;
  add(list, point);
  list[0]!.x = 9;
  return list;
}

const registry: Point[] = [];

function create(x: i32): Point {
  const point: Point = { x, y: 0 };
  registry.push(point);
  return point;
}

export function case_return(): Point[] {
  const point = create(4);
  const x = point.x;
  registry[0]!.y = x;
  return registry;
}

export function case_capture(): i32 {
  const readers: (() => i32)[] = [];
  const point: Point = { x: 1, y: 2 };
  point.x = 40;
  readers.push(() => point.x + point.y);
  return readers[0]!();
}

export function case_field_store(): Unit {
  const at: Point = { x: 0, y: 0 };
  at.y = 1;
  const unit: Unit = { name: "u", at };
  unit.at.x = 6;
  return unit;
}

export function case_array_store(): Point[] {
  const path: Point[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const point: Point = { x: i, y: 0 };
    point.y = i * i;
    path.push(point);
  }
  path[2]!.x = -1;
  return path;
}

export function case_removed_element(): i32[] {
  const list = units();
  const first = list[0]!;
  first.at.x = 9;
  const x = first.at.x;
  list.shift();
  return [x, list.length, list[0]!.at.x];
}

export function case_replaced_parent(): i32[] {
  let unit: Unit = { name: "old", at: { x: 1, y: 1 } };
  const at = unit.at;
  at.x = 3;
  const sum = at.x + at.y;
  unit = { name: "new", at: { x: 0, y: 0 } };
  unit.at.y = sum;
  return [unit.at.x, unit.at.y];
}

export function case_filtered(): Unit[] {
  const list = units();
  const near = list.filter((unit) => unit.at.x < 2);
  near[0]!.at.x = 50;
  return near;
}

export function case_shallow_copy(): Unit {
  const source: Unit = { name: "s", at: { x: 1, y: 1 } };
  const changed: Unit = { ...source, name: "t" };
  changed.at.x = 2;
  return changed;
}

export function case_overlapping_arguments(): i32[] {
  const append = (into: i32[], from: readonly i32[]): void => {
    for (const value of from) into.push(value);
  };
  const values: i32[] = [1, 2];
  append(values, [...values]);
  return values;
}

export function case_loop_item(): Unit[] {
  const kept: Unit[] = [];
  for (const unit of units()) {
    unit.at.y = 0;
    if (unit.name === "b") kept.push(unit);
  }
  kept[0]!.name = "kept";
  return kept;
}

export function case_get_or_create(): Unit[] {
  const list = units();
  const indexOf = (name: string): i32 => {
    const at: i32 = list.findIndex((unit) => unit.name === name);
    if (at >= 0) return at;
    list.push({ name, at: { x: 0, y: 0 } });
    return list.length - 1;
  };
  for (const name of ["b", "c", "c"]) {
    const at = indexOf(name);
    list[at]!.at.x += 10;
  }
  return list;
}

export function case_helper_write(): Point[] {
  const move = (point: Point): void => {
    point.x += 1;
  };
  const list: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  move(point);
  list.push(point);
  move(list[0]!);
  return list;
}

export function case_closure_write(): Point[] {
  const list: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  const move = (): void => {
    point.x += 1;
  };
  move();
  move();
  list.push(point);
  return list;
}

export function case_stored_twice(): Point[] {
  const left: Point[] = [];
  const right: Point[] = [];
  const point: Point = { x: 1, y: 1 };
  left.push(point);
  right.push(point);
  const count: i32 = left.length + right.length;
  right[0]!.x = count;
  return right;
}

export function case_second_field(): i32[] {
  const state: { list: Unit[]; selected: i32 } = { list: units(), selected: 1 };
  state.list[state.selected]!.at.x = 30;
  return state.list.map((unit) => unit.at.x);
}
