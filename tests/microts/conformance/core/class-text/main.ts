// The canonical text of an instance: the name of its class and its data fields.
import type { f32, i32 } from "@pocketjs/framework/solid/std";
import { f32 as single } from "@pocketjs/framework/solid/std";
import Unnamed, { Point as OtherPoint } from "./names.ts";

class Point {
  constructor(public y: i32, public x: i32) {}
  sum(): i32 { return this.x + this.y; }
}

class Shape {
  private readonly corners: Point[] = [];
  protected depth: i32 = 1;
  centre: Point | undefined = undefined;
  label?: string;

  add(x: i32, y: i32): this {
    this.corners.push(new Point(y, x));
    return this;
  }

  get size(): i32 { return this.corners.length; }
  static made: i32 = 0;
}

class Box<T> {
  constructor(public readonly value: T) {}
}

class Pair<A, B> {
  constructor(public first: A, public second: B) {}
}

class Empty {}

class Circle { readonly kind = "circle"; constructor(public r: i32) {} }
class Square { readonly kind = "square"; constructor(public side: i32) {} }

class Node {
  next: Node | undefined = undefined;
  constructor(public id: i32) {}
}

export let current: Point = new Point(0, 0);
export const probes = ["current"];

export function case_result(): Point {
  current = new Point(1, 1);
  return new Point(1, 2);
}

export function case_fields(): Shape {
  return new Shape();
}

export function case_nested(): Shape {
  current.x = 9;
  const shape = new Shape().add(1, 2).add(3, 4);
  shape.centre = new Point(5, 6);
  shape.label = "a \"b\"";
  return shape;
}

export function case_arrays(): Point[][] {
  return [[new Point(1, 2), new Point(3, 4)], []];
}

export function case_options(): (Point | undefined)[] {
  const points = [new Point(1, 2)];
  return [points[0], points[1]];
}

export function case_absent(): Point | undefined {
  return [new Point(1, 2)].find((point) => point.x > 2);
}

export function case_in_object(): { at: Point; tags: Empty[]; "two words": Box<string> } {
  return { at: new Point(1, 2), tags: [new Empty(), new Empty()], "two words": new Box("x") };
}

export function case_tuple(): [Point, i32, Empty] {
  return [new Point(7, 8), 1, new Empty()];
}

export function case_generic(): [Box<i32>, Box<Point>, Box<Box<f32>>, Box<i32 | undefined>] {
  return [new Box<i32>(1), new Box(new Point(1, 2)), new Box(new Box(single(0.5))), new Box<i32 | undefined>(undefined)];
}

export function case_generic_pair(): Pair<Box<string>, { n: i32 }[]> {
  return new Pair(new Box("k"), [{ n: 1 }]);
}

export function case_recursive(): Node {
  const first = new Node(1);
  first.next = new Node(2);
  return first;
}

export function case_union(): (Circle | Square)[] {
  const all: (Circle | Square)[] = [new Circle(1), new Square(2)];
  for (const one of all) if (one.kind === "square") one.side += 1;
  return all;
}

// The names of two classes may be equal.
export function case_equal_names(): [Point, OtherPoint] {
  return [new Point(1, 2), new OtherPoint(1, 2)];
}

// A class without a name prints as an object does.
export function case_unnamed(): Unnamed {
  const value = new Unnamed();
  value.up();
  return value;
}

// A spread and a rest take the fields and leave the class.
export function case_spread(): { x: i32; y: i32; z: i32 } {
  return { ...new Point(1, 2), z: 3 };
}

export function case_rest(): { x: i32 } {
  const { y: _, ...rest } = new Point(1, 2);
  return rest;
}

// At the type of a record the value is the record: the fields of that type and no class.
// @differs: the guest keeps the instance with all its fields; native value {x:2}
export function case_as_data(): { x: i32 } {
  return new Point(1, 2);
}
