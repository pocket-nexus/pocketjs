// Type predicates and assertion functions whose body tests what the type states.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; s: i32 } | { kind: "dot" };
type Circle = Extract<Shape, { kind: "circle" }>;

const isCircle = (shape: Shape): shape is Circle => shape.kind === "circle";
const isLarge = (shape: Shape): shape is Circle => shape.kind === "circle" && shape.r > 5;

function isDrawn(shape: Shape): shape is Exclude<Shape, { kind: "dot" }> {
  return isCircle(shape) || shape.kind === "square";
}

function isDefined<T>(x: T | undefined): x is T {
  return x !== undefined;
}

function assertCircle(shape: Shape): asserts shape is Circle {
  if (shape.kind !== "circle") throw new Error("no circle");
}

function assert(ok: boolean): asserts ok {
  if (!ok) throw new Error("assert");
}

const circle = (r: i32): Shape => ({ kind: "circle", r });
const square = (s: i32): Shape => ({ kind: "square", s });

const area = (shape: Shape): i32 => (isCircle(shape) ? shape.r * 3 : isDrawn(shape) ? shape.s : -1);

const largeRadius = (shape: Shape): i32 => {
  if (isLarge(shape)) return shape.r;
  return 0;
};

export function case_branches(): i32[] {
  return [area(circle(2)), area(square(3)), area({ kind: "dot" })];
}

export function case_with_a_condition(): i32[] {
  return [largeRadius(circle(2)), largeRadius(circle(9)), largeRadius(square(7))];
}

export function case_filter(): i32[] {
  return [circle(1), square(2), circle(3)].filter(isCircle).map((c) => c.r);
}

export function case_filter_present(): i32[] {
  const xs: (i32 | undefined)[] = [1, undefined, 3];
  return xs.filter(isDefined);
}

export function case_filter_inferred(): i32 {
  return [square(2), circle(3)].filter((s) => s.kind === "circle").reduce((t, c) => t + c.r, 0);
}

export function case_find(): i32 {
  return [square(2), circle(3)].find(isCircle)?.r ?? -1;
}

export function case_assertion(): i32 {
  const shape = circle(4);
  assertCircle(shape);
  return shape.r;
}

export function case_assertion_of_a_condition(): i32 {
  const shape = circle(4);
  assert(shape.kind === "circle");
  return shape.r;
}

export function case_two_members(): i32 {
  const shape = square(4);
  if (isDrawn(shape)) return shape.kind === "circle" ? shape.r : shape.s;
  return 0;
}
