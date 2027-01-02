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

type Counted = { kind: "coin"; count: i32 } | { kind: "gem"; count: i32 };
type Item = Counted | { kind: "key" };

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

export function case_callback_argument(): i32 {
  const each = (values: readonly i32[], action: (value: i32) => void): void => {
    for (const value of values) action(value);
  };
  const values: i32[] = [1, 2, 3];
  let sum: i32 = 0;
  each(values, (value) => {
    sum += value * values.length;
  });
  return sum;
}

interface Link {
  value: i32;
  next?: Link;
}

export function case_cursor(): i32[] {
  const head: Link = { value: 1, next: { value: 2, next: { value: 3 } } };
  let at = head;
  while (at.next !== undefined) at = at.next;
  return [head.value, at.value];
}

export function case_manual_shift(): string {
  const list = units();
  list.push({ name: "c", at: { x: 3, y: 3 } });
  for (let i: i32 = 1; i < list.length; i++) list[i - 1] = list[i]!;
  list.pop();
  return list.map((unit) => unit.name).join("");
}

export function case_replaced_on_one_path(): i32[] {
  const run = (replace: boolean): i32 => {
    const list = units();
    const first = list[0]!;
    if (replace) list[0] = { name: "c", at: { x: 30, y: 30 } };
    return first.at.x * 100 + list[0]!.at.x;
  };
  return [run(true), run(false)];
}

// The operations move the elements and write none of them, so both names show the same fields.
export function case_unshifted_array(): string {
  const list = units();
  const first = list[0]!;
  list.unshift({ name: "c", at: { x: 3, y: 3 } });
  return `${first.name} ${list.map((unit) => unit.name).join("")}`;
}

export function case_spliced_array(): string {
  const list = units();
  const second = list[1]!;
  list.splice(0, 1);
  return `${second.name} ${list.map((unit) => unit.name).join("")}`;
}

export function case_sorted_array(): string {
  const list = units();
  const first = list[0]!;
  list.sort((a, b) => b.at.x - a.at.x);
  return `${first.name} ${list.map((unit) => unit.name).join("")}`;
}

export function case_reversed_array(): string {
  const list = units();
  const first = list[0]!;
  list.reverse();
  return `${first.name} ${list.map((unit) => unit.name).join("")}`;
}

export function case_reassigned_parameter(): i32[] {
  const total = (values: readonly i32[], restart: boolean): i32 => {
    if (restart) values = [100];
    return values.reduce((sum, value) => sum + value, 0);
  };
  const values: i32[] = [1, 2];
  return [total(values, true), total(values, false), ...values];
}

export function case_filled_array(): i32 {
  const points: Point[] = new Array<Point>(3).fill({ x: 4, y: 1 });
  const shared: Point = { x: 2, y: 2 };
  const others: Point[] = [{ x: 1, y: 1 }, { x: 1, y: 1 }];
  others.fill(shared);
  points[0] = { x: 9, y: 9 };
  return points[0].x + points[2]!.x + others[1]!.x + shared.y;
}

export function case_filled_parameter(): i32[] {
  const orOrigin = (point?: Point): Point => {
    point ??= { x: 7, y: 7 };
    return point;
  };
  const list: Point[] = [{ x: 1, y: 2 }];
  const present = orOrigin(list.at(0));
  const absent = orOrigin(list.at(3));
  const omitted = orOrigin();
  omitted.x += 1;
  return [present.x, absent.x, omitted.x, list[0]!.y];
}

export function case_union_members(): i32 {
  const items: Item[] = [{ kind: "coin", count: 3 }, { kind: "key" }];
  const count = (item: Counted): i32 => item.count;
  let sum: i32 = 0;
  for (const item of items) if (item.kind !== "key") sum += count(item) + item.count;
  return sum;
}

const table: { rows: Point[] } = { rows: units().map(({ at }) => at) };
const firstRow = table.rows[0]!;

export function case_module_constant_replaced(): i32[] {
  const before = table.rows[0]!.x + firstRow.x;
  table.rows = [];
  return [before, firstRow.x, table.rows.length];
}

type Row = i32[] & { readonly __newtype?: "Row" };

export function case_newtype_over_array(): string {
  const plain: i32[] = [1];
  plain.push(2);
  const row: Row = plain;
  return `${plain.length} ${row.length} ${row[1]!}`;
}
