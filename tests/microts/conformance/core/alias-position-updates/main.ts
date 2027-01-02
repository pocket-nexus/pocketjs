// An index expression that assigns its variable: the element is the one at the value of the
// expression, and every other element stays apart from it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

const points = (count: i32): Point[] => Array.from({ length: count }, (_, i) => ({ x: i + 1 }));

const text = (list: readonly Point[]): string => list.map(({ x }) => `${x}`).join(" ");

const raise = (point: Point, by: i32): i32 => {
  point.x += by;
  return point.x;
};

export function case_read_after_update(): string {
  const list = points(4);
  let i: i32 = 0;
  const first = list[i++]!;
  const third = list[++i]!;
  first.x = 10;
  third.x = 30;
  return `${i} ${first.x} ${third.x} ${text(list)}`;
}

export function case_counted_down(): string {
  const list = points(4);
  let i: i32 = 3;
  const last = list[i--]!;
  const second = list[--i]!;
  last.x = 40;
  second.x = 20;
  return `${i} ${last.x} ${second.x} ${text(list)}`;
}

export function case_taken_and_stored(): string {
  const list = points(5);
  let to: i32 = 0;
  for (let from: i32 = 0; from < list.length; from++) {
    const point = list[from]!;
    if (point.x % 2 === 0) continue;
    list[from] = { x: 0 };
    point.x *= 10;
    list[to++] = point;
  }
  return `${to} ${text(list)}`;
}

export function case_call_argument(): string {
  const list = points(4);
  let i: i32 = 0;
  const sum = raise(list[i++]!, 10) + raise(list[i++]!, 20) + raise(list[(i += 1)]!, 30);
  return `${i} ${sum} ${text(list)}`;
}

export function case_replaced_while_held(): string {
  const list = points(3);
  let i: i32 = 0;
  const first = list[i]!;
  list[i++] = { x: 7 };
  first.x = 5;
  list[i++]!.x += first.x;
  return `${i} ${first.x} ${text(list)}`;
}

class Ring {
  slots: Point[] = points(4);
  head: i32 = 0;

  exchange(x: i32): Point {
    const taken = this.slots[this.head]!;
    this.slots[this.head++] = { x };
    taken.x += 100;
    return taken;
  }
}

export function case_position_in_field(): string {
  const ring = new Ring();
  const first = ring.exchange(50);
  const second = ring.exchange(60);
  first.x++;
  return `${ring.head} ${first.x} ${second.x} ${text(ring.slots)}`;
}
