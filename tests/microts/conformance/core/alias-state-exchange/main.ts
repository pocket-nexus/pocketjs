// Objects change places between variables of the module, fields and arrays. Every object has one
// name at each write, in this call and in the next one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

let front: Point[] = [{ x: 1, y: 0 }];
let back: Point[] = [{ x: 2, y: 0 }, { x: 3, y: 0 }];

const text = (list: readonly Point[]): string => list.map(({ x, y }) => `${x}:${y}`).join(" ");

function flip(): void {
  const shown = front;
  front = back;
  back = shown;
}

export function case_two_buffers(): string {
  flip();
  front[0]!.y = 1;
  back.push({ x: 4, y: 0 });
  const first = `${text(front)} | ${text(back)}`;
  flip();
  front[1]!.y = 2;
  return `${first} / ${text(front)} | ${text(back)}`;
}

let first: Point = { x: 1, y: 0 };
let second: Point = { x: 2, y: 0 };

export function case_two_objects(): string {
  const held = first;
  first = second;
  second = held;
  first.y = 7;
  return `${first.x}:${first.y} ${second.x}:${second.y}`;
}

class Screen {
  private shown: i32[] = [0, 0];
  private next: i32[] = [0, 0];

  draw(value: i32): string {
    this.next[0] = value;
    const shown = this.shown;
    this.shown = this.next;
    this.next = shown;
    return this.shown.join(",");
  }
}

export function case_fields(): string {
  const screen = new Screen();
  return [1, 2, 3].map((value) => screen.draw(value)).join(" ");
}

interface Layer {
  items: Point[];
}

function advance(layer: Layer): void {
  const before = layer.items;
  layer.items = [];
  for (const item of before) {
    item.x++;
    if (item.x < 5) layer.items.push(item);
  }
}

export function case_rebuilt_field(): string {
  const layer: Layer = { items: [{ x: 1, y: 0 }, { x: 3, y: 0 }] };
  advance(layer);
  advance(layer);
  layer.items[0]!.y = 9;
  return text(layer.items);
}

const active: Point[] = [];
const resting: Point[] = [];

function register(x: i32): void {
  const point: Point = { x, y: 0 };
  active.push(point);
  resting.push(point);
}

// One object is in two arrays, and nothing writes it.
export function case_one_object_in_two_arrays(): string {
  register(1);
  register(2);
  active.unshift(active[active.length - 1]!);
  active[active.length] = resting[resting.length - 1]!;
  return `${text(active)} | ${text(resting)}`;
}

class Cache {
  private value?: Point;
  reads: i32 = 0;

  // The name from before the assignment keeps saying that there was no value.
  get(): string {
    const before = this.value;
    this.value ??= { x: 4, y: 0 };
    this.value.y += 1;
    this.reads += 1;
    return before === undefined ? "made" : `found ${this.value.y}`;
  }
}

export function case_filled_field(): string {
  const cache = new Cache();
  return `${cache.get()} ${cache.get()} ${cache.reads}`;
}

function fillAndReport(point?: Point): string {
  const given = point;
  const hadPoint = given !== undefined;
  point ??= { x: 1, y: 1 };
  point.x += 1;
  return `${hadPoint} ${point.x}`;
}

export function case_filled_parameter(): string {
  const own: Point = { x: 8, y: 0 };
  return `${fillAndReport()} ${fillAndReport(own)} ${own.x}`;
}
