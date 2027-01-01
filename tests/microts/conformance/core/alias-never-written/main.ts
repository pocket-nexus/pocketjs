// An object has two names in use and no write happens through either. Each function is the
// legal form of `negative/core/alias-<name>.ts`.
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

export function case_assignment(): Point[] {
  const current: Point = { x: 1, y: 2 };
  let saved: Point = { x: 0, y: 0 };
  const x = saved.x;
  saved = current;
  return [{ x, y: 0 }, saved, current];
}

export function case_argument(): i32[] {
  const add = (list: Point[], point: Point): void => {
    list.push(point);
  };
  const list: Point[] = [];
  const point: Point = { x: 1, y: 2 };
  add(list, point);
  add(list, point);
  return [list.length, list[1]!.y, point.y];
}

const registry: Point[] = [];

function create(x: i32): Point {
  const point: Point = { x, y: 0 };
  registry.push(point);
  return point;
}

export function case_return(): i32[] {
  const first = create(4);
  const second = create(5);
  return [first.x, second.x, ...registry.map((point) => point.x)];
}

export function case_capture(): i32 {
  const readers: (() => i32)[] = [];
  const point: Point = { x: 1, y: 2 };
  readers.push(() => point.x);
  readers.push(() => point.y);
  return readers.map((read) => read()).reduce((sum, value) => sum * 10 + value, point.x);
}

export function case_field_store(): i32 {
  const at: Point = { x: 3, y: 4 };
  const unit: Unit = { name: "u", at };
  return unit.at.x * at.y;
}

export function case_array_store(): Point[] {
  const origin: Point = { x: 0, y: 0 };
  const path: Point[] = [origin];
  path.push({ x: 1, y: 1 });
  path.push(origin);
  return path;
}

export function case_filtered(): string {
  const list = units();
  const near = list.filter((unit) => unit.at.x < 2);
  return `${near.length} ${near[0]!.name} ${list.length} ${list[0]!.name}`;
}

export function case_shallow_copy(): Unit[] {
  const source: Unit = { name: "s", at: { x: 1, y: 1 } };
  const renamed: Unit = { ...source, name: "t" };
  return [source, renamed];
}

export function case_overlapping_arguments(): i32 {
  const dot = (a: readonly i32[], b: readonly i32[]): i32 => a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);
  const values: i32[] = [1, 2, 3];
  return dot(values, values);
}

export function case_loop_item(): Unit[] {
  const list = units();
  const doubled: Unit[] = [];
  for (const unit of list) {
    doubled.push(unit);
    doubled.push(unit);
  }
  return [...doubled, ...list];
}

export function case_stored_twice(): Point[][] {
  const point: Point = { x: 1, y: 1 };
  const left: Point[] = [point];
  const right: Point[] = [{ x: 0, y: 0 }];
  right.push(point);
  left.push({ x: 5, y: 5 });
  return [left, right];
}

export function case_second_field(): string {
  const list = units();
  const state: { list: Unit[]; selected?: Unit } = { list };
  state.selected = state.list[1];
  return `${state.selected?.name} ${state.list[1]!.name}`;
}

export function case_slot_is_replaced(): Point[][] {
  const point: Point = { x: 1, y: 1 };
  const left: Point[] = [point];
  const right: Point[] = [point];
  left[0] = { x: 9, y: 9 };
  return [left, right];
}
