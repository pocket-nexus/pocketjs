// A method gets an element of an array of its own object. What the method writes through the
// element and what it uses through `this` are different parts of the object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Body {
  at: Point;
  speed: Point;
  hits: i32;
  tags: string[];
}

const body = (x: i32, dx: i32): Body => ({ at: { x, y: 0 }, speed: { x: dx, y: 1 }, hits: 0, tags: [] });

class World {
  readonly bodies: Body[] = [body(0, 1), body(5, 2), body(9, -3)];
  readonly bounds: Point = { x: 10, y: 10 };
  readonly events: string[] = [];
  gravity: i32 = 2;
  moved: i32 = 0;

  // Reads one field of the object beside the element.
  private fall(one: Body): void {
    one.at.y += this.gravity;
  }

  fallAll(): void {
    for (const one of this.bodies) this.fall(one);
  }

  // Writes a field of the object beside the element.
  private step(one: Body): void {
    one.at.x += one.speed.x;
    this.moved += 1;
  }

  stepAll(): void {
    for (let i: i32 = 0; i < this.bodies.length; i++) this.step(this.bodies[i]!);
  }

  // The writes of both are in helpers that the method calls.
  private bounce(one: Body): void {
    if (this.isOutside(one.at)) this.turn(one);
  }

  private isOutside(at: Point): boolean {
    return at.x < 0 || at.x >= this.bounds.x;
  }

  private turn(one: Body): void {
    one.speed.x = -one.speed.x;
    one.hits += 1;
    one.tags.push(`hit ${one.hits}`);
    this.events.push(`${one.at.x}`);
  }

  bounceAll(): void {
    this.bodies.forEach((one) => this.bounce(one));
  }

  // The argument is a part of the element.
  private clamp(at: Point): void {
    if (at.x >= this.bounds.x) at.x = this.bounds.x - 1;
    if (at.x < 0) at.x = 0;
  }

  clampAll(): void {
    for (const { at } of this.bodies) this.clamp(at);
  }

  clampOne(i: i32): void {
    this.clamp(this.bodies[i]!.at);
  }

  text(): string {
    return this.bodies.map((one) => `${one.at.x},${one.at.y},${one.speed.x},${one.hits},${one.tags.length}`).join(" ");
  }
}

export function case_reads_a_field(): string {
  const world = new World();
  world.fallAll();
  world.gravity = 5;
  world.fallAll();
  return world.text();
}

export function case_writes_a_field(): string {
  const world = new World();
  world.stepAll();
  world.stepAll();
  return `${world.text()} moved ${world.moved}`;
}

export function case_through_helpers(): string {
  const world = new World();
  for (let frame: i32 = 0; frame < 5; frame++) {
    world.stepAll();
    world.bounceAll();
  }
  return `${world.text()} events ${world.events.join(",")}`;
}

export function case_part_of_an_element(): string {
  const world = new World();
  for (let frame: i32 = 0; frame < 4; frame++) world.stepAll();
  world.clampOne(1);
  const first = world.text();
  world.clampAll();
  return `${first} / ${world.text()}`;
}

interface State {
  items: Point[];
  offset: Point;
  count: i32;
}

const state: State = { items: [{ x: 1, y: 1 }, { x: 2, y: 2 }], offset: { x: 10, y: 20 }, count: 0 };

function shift(one: Point, offset: Point): void {
  one.x += offset.x;
  one.y += offset.y;
}

function shiftAndCount(one: Point): void {
  shift(one, state.offset);
  state.count += 1;
}

// The object of the module is not an argument: the function names it.
export function case_module_state(): string {
  for (const one of state.items) shiftAndCount(one);
  shiftAndCount(state.items[1]!);
  return `${state.items.map(({ x, y }) => `${x},${y}`).join(" ")} ${state.count}`;
}

class Queue {
  readonly waiting: Point[] = [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];

  // The length is no part of an element.
  private place(one: Point): void {
    one.y = this.waiting.length;
  }

  placeAll(): string {
    for (const one of this.waiting) this.place(one);
    this.waiting.pop();
    this.place(this.waiting[0]!);
    return this.waiting.map(({ x, y }) => `${x},${y}`).join(" ");
  }
}

export function case_length_of_the_array(): string {
  return new Queue().placeAll();
}

class Grid {
  readonly rows: i32[][] = [[1, 2], [3, 4]];
  readonly factor: i32[] = [10, 100];

  private scale(row: i32[], by: i32): void {
    for (let i: i32 = 0; i < row.length; i++) row[i] = row[i]! * this.factor[by]!;
    row.push(by);
  }

  scaleAll(): string {
    for (let i: i32 = 0; i < this.rows.length; i++) this.scale(this.rows[i]!, i);
    return this.rows.map((row) => row.join(",")).join(" ");
  }
}

export function case_elements_are_arrays(): string {
  return new Grid().scaleAll();
}
