// Elements are named by a position that is known, counts from the end, or changes. Each function
// named after a file `negative/core/alias-<name>.ts` is its legal form: no name of an object is
// used after the object was written through another one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const kept: { point: Point } = { point: { x: 0, y: 0 } };

const points = (count: i32): Point[] => Array.from({ length: count }, (_, i) => ({ x: i + 1, y: 0 }));

const text = (list: readonly Point[]): string => list.map(({ x, y }) => `${x}:${y}`).join(" ");

export function case_moved_after_kept(): string {
  const keepAndInsert = (source: { point: Point }, list: Point[]): void => {
    kept.point = source.point;
    list.unshift({ x: 9, y: 9 });
  };
  const list = points(1);
  keepAndInsert({ point: list[0]! }, list);
  const before = text(list);
  kept.point.x = 5;
  return `${before} ${kept.point.x}`;
}

export function case_removed_duplicate(): string {
  const point: Point = { x: 1, y: 1 };
  const list: Point[] = [point, point, { x: 7, y: 7 }];
  const first = list.shift()!;
  list[0] = { x: 3, y: 3 };
  first.x = 5;
  return `${first.x} ${text(list)}`;
}

export function case_appended_own_element(): string {
  const list = points(3);
  list[list.length] = list[list.length - 1]!;
  list.at(-3)!.x = 5;
  const before = text(list);
  list.pop();
  list.at(-1)!.x = 6;
  return `${before} / ${text(list)}`;
}

const slots = points(2);

export function case_captured_index(): string {
  const setter = (at: i32): ((point: Point) => void) => (point) => {
    slots[at] = point;
  };
  const setFirst = setter(0);
  const setSecond = setter(1);
  const point: Point = { x: 3, y: 3 };
  setFirst(point);
  const x = point.x;
  setSecond({ x: 5, y: 5 });
  slots[1]!.x += x;
  return text(slots);
}

export function case_position_changed_by_callee(): string {
  const list = points(3);
  let at: i32 = 0;
  const pick = (index: i32): Point => {
    at = at + 1;
    return list[index]!;
  };
  const first = pick(at).x;
  list[at]!.x = 100;
  return `${first} ${text(list)} ${at}`;
}

export function case_position_before_the_next_argument(): string {
  const pick = (list: Point[], at: i32, _next: i32): Point => list[at]!;
  const list = points(2);
  let at: i32 = 0;
  const point = pick(list, at, ++at);
  point.x = 50;
  list[at]!.x = 60;
  return text(list);
}

export function case_integer_loop_variable(): string {
  const list = points(3);
  for (const at of [2, 0]) {
    kept.point = list[at]!;
    list[at] = { x: 10 + at, y: 0 };
    kept.point.y = 7;
  }
  [1, 2].forEach((at) => {
    list[at]!.y += at;
  });
  return `${text(list)} ${kept.point.x}:${kept.point.y}`;
}

export function case_negative_position(): string {
  const list = points(4);
  const at: i32 = -1;
  const from: i32 = -2;
  list.at(at)!.y = 1;
  const last = list[3]!;
  last.x += list.at(from)!.x;
  list.splice(from, 1);
  list[2]!.y += 5;
  return text(list);
}

export function case_splice_at_the_end(): string {
  const list = points(4);
  kept.point = list.at(-1)!;
  list.splice(-1, 5, { x: 8, y: 8 });
  kept.point.x = 70;
  list.at(-1)!.y = 9;
  list.splice(-2, 1, { x: 6, y: 6 }, { x: 5, y: 5 });
  list.at(-3)!.y = 1;
  return `${text(list)} ${kept.point.x}`;
}

// The last element takes the place of the removed one. At the last position, and at the length, it
// stays where it is.
function removeAt(list: Point[], at: i32): void {
  list[at] = list[list.length - 1]!;
  list.pop();
}

export function case_last_for_removed(): string {
  const list = points(5);
  removeAt(list, 1);
  list[1]!.y = 1;
  removeAt(list, list.length - 1);
  list.at(-1)!.y = 2;
  removeAt(list, list.length);
  list.at(-1)!.y += 3;
  return text(list);
}

function takeAt(list: Point[], at: i32): Point {
  const taken = list[at]!;
  list[at] = list[list.length - 1]!;
  list.pop();
  return taken;
}

export function case_removed_is_written(): string {
  const list = points(4);
  const second = takeAt(list, 1);
  second.y = 1;
  const last = takeAt(list, 2);
  last.y = 2;
  list[1]!.y = 3;
  return `${second.x}:${second.y} ${last.x}:${last.y} ${text(list)}`;
}

export function case_position_before_the_value(): string {
  const list = points(2);
  const point: Point = { x: 3, y: 3 };
  let at: i32 = 0;
  const next = list.with(at, ((at = 1), point));
  next[1] = { x: 0, y: at };
  const before = text(next);
  point.x = 5;
  return `${before} ${point.x}`;
}

function rounds(at: i32): string {
  const slots = points(2);
  const held: Point = { x: 10, y: 0 };
  for (let round: i32 = 0; round < 2; round++) {
    slots[at] = held;
    const taken = slots[round]!;
    slots[round] = { x: 50, y: 0 };
    slots[at] = taken;
    if (round === 1) {
      slots[0] = { x: 7, y: 0 };
      const before = text(slots);
      held.x = 5;
      return `${before} ${held.x}`;
    }
  }
  return "";
}

export function case_equal_in_a_later_round(): string {
  return rounds(1);
}

function removeFound(list: Point[], x: i32): Point | undefined {
  const at = list.findIndex((point) => point.x === x);
  if (at === -1) return undefined;
  const found = list[at]!;
  list.splice(at, 1);
  found.y = 9;
  return found;
}

function removeNotNegative(list: Point[], at: i32): i32 {
  if (!(at >= 0 && at < list.length)) return -1;
  const removed = list[at]!;
  list.splice(at, 1);
  removed.y += 5;
  return removed.x * 10 + removed.y;
}

export function case_removed_where_found(): string {
  const list = points(4);
  const found = removeFound(list, 2);
  const missing = removeFound(list, 7);
  return `${found?.x}:${found?.y} ${missing === undefined} ${removeNotNegative(list, 2)} ${removeNotNegative(list, -1)} ${text(list)}`;
}

export function case_removed_in_a_loop(): string {
  const list = points(6);
  const removed: Point[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const point = list[i]!;
    if (point.x % 2 !== 0) continue;
    list.splice(i, 1);
    removed.push(point);
  }
  removed[0]!.y = 1;
  for (let i: i32 = 0; i < list.length; i++) {
    const point = list[i]!;
    if (point.x !== 3) continue;
    list.splice(i, 1);
    i--;
    point.y = 2;
    removed.push(point);
  }
  return `${text(removed)} | ${text(list)}`;
}

// `j` starts behind `i`, so the two arguments are two elements in every round.
export function case_every_two_elements(): string {
  const collide = (a: Point, b: Point): void => {
    a.y += b.x;
  };
  const list = points(4);
  for (let i: i32 = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) collide(list[i]!, list[j]!);
  for (let j: i32 = 1; j < list.length; j++) collide(list[0]!, list[j]!);
  return text(list);
}

// An element that is there has a position that is not below 0, so `splice` removes that element.
export function case_removed_where_present(): string {
  const move = (from: Point[], to: Point[], at: i32): void => {
    const point = from[at];
    if (point === undefined) return;
    from.splice(at, 1);
    point.y += 7;
    to.push(point);
  };
  const list = points(4);
  const moved: Point[] = [];
  move(list, moved, 1);
  move(list, moved, -1);
  move(list, moved, 9);
  const last = list[list.length - 1]!;
  const before = list[0]!;
  list.splice(0, 1);
  before.y = last.x;
  moved.push(before);
  return `${text(moved)} | ${text(list)}`;
}

class Line {
  readonly items: Point[] = [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
  at: i32 = 0;
  lookups: i32 = 0;

  private advance(by: i32): void {
    if (by > 0) this.at = this.at + by;
  }

  takeThen(next: i32): Point {
    const at = this.at;
    const item = this.items[at]!;
    this.at = next;
    this.items[at] = { x: 9, y: 9 };
    return item;
  }

  takeAfter(by: i32): Point {
    this.advance(by);
    const item = this.items[this.at]!;
    this.items[this.at] = { x: 9, y: 9 };
    return item;
  }

  find(among: Point[]): Point[] {
    this.lookups = 1;
    among[1]!.x = 7;
    return [among[0]!, this.items[2]!];
  }
}

export function case_position_field_written(): string {
  const line = new Line();
  const item = line.takeThen(1);
  item.x = 5;
  return `${item.x} ${line.items[0]!.x} ${line.at}`;
}

export function case_position_field_written_by_call(): string {
  const line = new Line();
  const item = line.takeAfter(1);
  item.x = 5;
  return `${item.x} ${line.items[1]!.x} ${line.at}`;
}

export function case_kept_through_two_arguments(): i32 {
  const line = new Line();
  const found = line.find(line.items);
  found[0]!.x = 9;
  return found[1]!.x;
}

/** The new object is stored under the name that writes it. */
export function case_written_through_old_field(): string {
  const place: Point = { x: 2, y: 0 };
  const player = { at: { x: 1, y: 0 } as Point };
  const scene: { at: Point }[] = [player];
  scene[0]!.at = place;
  scene[0]!.at.x = 9;
  return text(scene.map(({ at }) => at));
}
