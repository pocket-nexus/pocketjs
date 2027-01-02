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

export function case_best_element(): Unit {
  const list = units();
  let best = list[0]!;
  for (const unit of list) if (unit.at.x > best.at.x) best = unit;
  best.name = "best";
  return best;
}

export function case_conditional_local(): Point {
  const choose = (first: boolean): Point => {
    const a: Point = { x: 1, y: 1 };
    const b: Point = { x: 2, y: 2 };
    const chosen = first ? a : b;
    chosen.x = 9;
    return chosen;
  };
  return choose(false);
}

export function case_returned_choice(): Point {
  const larger = (a: Point, b: Point): Point => (a.x > b.x ? a : b);
  const a: Point = { x: 1, y: 1 };
  const b: Point = { x: 2, y: 2 };
  const top = larger(a, b);
  top.x = 0;
  return top;
}

const kept: Point[] = [];

const keep = (point: Point): void => {
  kept.push(point);
};

const moveKept = (): void => {
  for (const point of kept) point.x += 1;
};

export function case_module_state(): Point[] {
  const point: Point = { x: 1, y: 1 };
  point.y = 5;
  keep(point);
  moveKept();
  moveKept();
  return kept;
}

export function case_closure_state(): i32[] {
  const counter = (start: i32): (() => i32) => {
    let count = start;
    return () => {
      count += 1;
      return count;
    };
  };
  const next = counter(0);
  next();
  const source: { next: () => i32 } = { next };
  return [source.next(), source.next()];
}

export function case_literal_argument(): i32 {
  const bump = (unit: Unit): i32 => {
    unit.at.x += 1;
    return unit.at.x;
  };
  const at: Point = { x: 5, y: 5 };
  return bump({ name: "u", at });
}

export function case_swapped_local(): Point[] {
  const list: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
  const first = list[0]!;
  list[0] = list[1]!;
  list[1] = first;
  list[1]!.x = 9;
  return list;
}

export function case_element_removed_by_call(): Unit[] {
  const removeFirst = (list: Unit[]): void => {
    list.splice(0, 1);
  };
  const list = units();
  const first = list[0]!;
  first.at.x = 9;
  const x = first.at.x;
  removeFirst(list);
  list[0]!.at.x += x;
  return list;
}

export function case_nullish_local(): i32[] {
  const collect = (value: i32, into?: i32[]): i32[] => {
    into ??= [];
    into.push(value);
    return into;
  };
  const own: i32[] = [1];
  collect(2, own);
  return [...own, ...collect(3)];
}

export function case_written_choice(): Point[] {
  const larger = (a: Point, b: Point): Point => (a.x > b.x ? a : b);
  const a: Point = { x: 1, y: 1 };
  const b: Point = { x: 2, y: 2 };
  const x = larger(a, b).x;
  if (x === b.x) b.x = 0;
  else a.x = 0;
  return [a, b];
}

export function case_returned_field_choice(): i32[] {
  const pick = (pair: { left: Point; right: Point }, left: boolean): Point => (left ? pair.left : pair.right);
  const pair: { left: Point; right: Point } = { left: { x: 1, y: 1 }, right: { x: 2, y: 2 } };
  const sum = pick(pair, true).x + pick(pair, false).x;
  pair.right.x = sum;
  return [pair.left.x, pair.right.x];
}

export function case_reassigned_parameter(): i32[][] {
  const restart = (values: i32[]): i32[] => {
    values.push(0);
    const own: i32[] = [];
    own.push(1);
    return own;
  };
  const values: i32[] = [5];
  return [restart(values), values];
}

export function case_reassigned_optional_parameter(): i32[] {
  const count = (value: i32, into?: i32[]): i32 => {
    into ??= [];
    into.push(value);
    return into.length;
  };
  const own: i32[] = [7, 8];
  return [count(1), count(1, own), own.length];
}

const moving: Point[] = [];

const spawn = (x: i32): Point => {
  const point: Point = { x, y: 0 };
  moving.push(point);
  return point;
};

const moveAll = (): void => {
  for (const point of moving) point.x += 1;
};

export function case_returned_then_moved(): i32[] {
  const point = spawn(4);
  const x = point.x;
  moveAll();
  return [x, moving[0]!.x];
}

class Scene {
  points: Point[] = [];

  add(point: Point): void {
    this.points.push(point);
  }

  step(): void {
    for (const point of this.points) point.x += 1;
  }
}

export function case_kept_by_method(): i32[] {
  const scene = new Scene();
  const point: Point = { x: 1, y: 1 };
  scene.add(point);
  const x = point.x;
  scene.step();
  return [x, scene.points[0]!.x];
}

const partOf = (unit: Unit): Point => unit.at;

export function case_stored_getter(): Unit {
  const parts: ((unit: Unit) => Point)[] = [partOf, (unit) => ({ x: unit.at.y, y: 0 })];
  const unit: Unit = { name: "a", at: { x: 1, y: 1 } };
  const x = parts[0]!(unit).x;
  const made = parts[1]!(unit);
  unit.at.x = x + made.x + 5;
  return unit;
}

export function case_written_by_comparator(): i32[] {
  const list = units();
  const sorted = list.toSorted((a, b) => {
    a.at.y = 5;
    b.at.y = 5;
    return b.at.x - a.at.x;
  });
  return sorted.map(({ at }) => at.x * 10 + at.y);
}

interface Group {
  points: Point[];
}

const group: Group = { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] };

export function case_callee_reads_replaced(): i32[] {
  const sumAndEmpty = (other: Group): i32 => {
    const sum = other.points.reduce((total, { x }) => total + x, 0);
    other.points = [];
    return sum;
  };
  return [sumAndEmpty(group), group.points.length];
}

class Tower {
  readonly points: Point[] = [{ x: 1, y: 1 }, { x: 2, y: 2 }];

  private raise(point: Point, by: i32, count: i32): void {
    point.y += by + count * 100;
  }

  raiseAll(): void {
    for (const point of this.points) this.raise(point, this.points[0]!.x, this.points.length);
  }
}

// The caller reads the array, and the callee gets the numbers.
export function case_method_reads_own_array(): Point[] {
  const tower = new Tower();
  tower.raiseAll();
  return tower.points;
}

export function case_number_array(): i32[] {
  const sum = (row: { cells: i32[] }): i32 => {
    let total: i32 = 0;
    for (const cell of row.cells) total += cell;
    return total;
  };
  const cells: i32[] = [7];
  const row = { cells };
  const before = sum(row) + row.cells.length;
  cells[0] = 1;
  cells[1] = 2;
  return [before, ...cells];
}

interface Tagged {
  tags: Point[];
  sizes: i32[];
}

const tagged: Tagged[] = [{ tags: [{ x: 1, y: 2 }], sizes: [1, 2] }];

function resize(): void {
  tagged[0]!.sizes[1] = 7;
}

/** The object is written below after its last read, so it is in its place until it is replaced. */
export function case_written_before_replaced(): i32[] {
  const all: Tagged[] = [tagged[0]!];
  const first = all[0]!.sizes.length;
  tagged[0]!.tags[0]!.x = 3;
  tagged[0] = { tags: [{ x: 4, y: 4 }], sizes: [3, 4] };
  const others: Tagged[] = [tagged[0]!];
  const second = others[0]!.sizes[1]!;
  resize();
  tagged[0] = { tags: [], sizes: [5] };
  return [first, second, tagged[0]!.tags.length, tagged[0]!.sizes[0]!];
}

interface Bundle {
  list: i32[];
}

export function case_stored_read_by_callee(): i32 {
  const sum = (bundle: Bundle): i32 => bundle.list.reduce((total, x) => total + x, 0);
  const list: i32[] = [7];
  list[0] = 1;
  const bundle: Bundle = { list };
  bundle.list.push(2);
  return sum(bundle);
}

export function case_receiver_replaced_by_argument(): i32[] {
  let s: i32[] = [1, 2];
  const filled = s.fill(7);
  s = [3];
  return filled.concat(s);
}

interface Cell {
  n: i32;
  next?: Cell;
}

export function case_stored_in_itself(): i32 {
  const cell: Cell = { n: 1, next: { n: 2 } };
  const inner = cell.next!;
  cell.next = { n: 3, next: inner };
  return cell.n * 100 + cell.next.n * 10 + (cell.next.next?.n ?? 0);
}

interface Two {
  left: Point;
  right: Point;
}

export function case_copy_with_shared_parts(): string {
  const point: Point = { x: 1, y: 1 };
  const list: Point[] = [point, point];
  const copy = list.slice();
  const before = copy[0]!.x + copy[1]!.x;
  point.x = 5;
  const twos: Two[] = [{ left: { x: 1, y: 1 }, right: { x: 2, y: 2 } }];
  const last = twos.pop()!;
  last.left.x = 7;
  const holder: { two: Two } = { two: last };
  holder.two.right.x = 8;
  return `${before} ${point.x} ${holder.two.left.x} ${holder.two.right.x}`;
}

type Value = { kind: "number"; value: i32 } | { kind: "list"; value: Point[] };

export function case_member_types_differ(): i32 {
  const point: Point = { x: 1, y: 1 };
  const value: Value = { kind: "list", value: [point] };
  const before = value.value.length;
  point.x = 5;
  return before + point.x;
}

const ranks: Point[] = [
  { x: 2, y: 0 },
  { x: 1, y: 0 },
  { x: 3, y: 0 },
];
let comparisons: i32 = 0;

const compareCounted = (a: Point, b: Point): i32 => {
  comparisons++;
  return a.x - b.x;
};

export function case_sorted_by_callee(): string {
  const size = ranks.length;
  ranks.sort((a, b) => compareCounted(a, b) * (size > 0 ? 1 : -1));
  ranks[0]!.y = 4;
  return `${ranks.map(({ x, y }) => `${x}:${y}`).join(" ")} ${comparisons > 0}`;
}

// The function writes one name of the object and gives the slot of the other one a new object.
export function case_written_under_both_names(): string {
  const set = (first: Point, holder: { point: Point }): void => {
    first.x = 1;
    holder.point = { x: 2, y: 0 };
  };
  const point: Point = { x: 0, y: 0 };
  const holder = { point };
  set(point, holder);
  return `${point.x} ${holder.point.x}`;
}
