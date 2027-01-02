// A type predicate whose body does not test what the type states. The narrowed value is tested where the
// predicate gives it the type.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; s: i32 };
type Circle = Extract<Shape, { kind: "circle" }>;

interface Item {
  n: i32;
}

const claimsCircle = (_shape: Shape): _shape is Circle => true;
const claimsItem = (_x: Item | undefined): _x is Item => true;

function claimsAfter(_shape: Shape): asserts _shape is Circle {}
function claimsCondition(_ok: boolean): asserts _ok {}

const circle = (r: i32): Shape => ({ kind: "circle", r });
const square = (s: i32): Shape => ({ kind: "square", s });

export function case_right(): i32 {
  const shape = circle(4);
  if (claimsCircle(shape)) shape.r += 1;
  return shape.kind === "circle" ? shape.r : 0;
}

export function case_trap_absent(): i32 {
  const items: Item[] = [];
  const item = items[0];
  return claimsItem(item) ? item.n : 0;
}

// @differs: the guest reads a property the object does not have; native trap
export function case_branch(): i32 {
  const shape = square(3);
  return claimsCircle(shape) ? shape.r : 0;
}

// @differs: the guest writes a property the object did not have; native trap
export function case_write(): i32 {
  const shape = square(3);
  if (claimsCircle(shape)) shape.r = 4;
  return 1;
}

// @differs: the guest reads a property the object does not have; native trap
export function case_filter(): i32 {
  return [square(2)].filter(claimsCircle)[0]!.r;
}

// @differs: the guest reads a property the object does not have; native trap
export function case_find(): i32 {
  return [square(2)].find(claimsCircle)!.r;
}

// @differs: the guest reads a property the object does not have; native trap
export function case_assertion(): i32 {
  const shape = square(3);
  claimsAfter(shape);
  return shape.r;
}

// @differs: the guest reads a property the object does not have; native trap
export function case_assertion_of_a_condition(): i32 {
  const shape = square(3);
  claimsCondition(shape.kind === "circle");
  return shape.r;
}
