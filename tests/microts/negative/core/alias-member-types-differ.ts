// The members of a union give one property different types. The object is in the property
// whichever member is declared first.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

type Value = { kind: "number"; value: i32 } | { kind: "list"; value: Point[] };

const firstOf = (value: Value): i32 => (value.kind === "list" ? value.value[0]!.x : value.value);

export function case_number_first(): i32 {
  const point: Point = { x: 1 };
  const value: Value = { kind: "list", value: [point] };
  point.x = 5; // @error MT7030 "`point`"
  return firstOf(value);
}

type Side = { kind: "left"; at: { left: Point } } | { kind: "right"; at: { right: Point } };

const sideOf = (side: Side): i32 => (side.kind === "right" ? side.at.right.x : side.at.left.x);

export function case_two_shapes(): i32 {
  const point: Point = { x: 1 };
  const side: Side = { kind: "right", at: { right: point } };
  point.x = 5; // @error MT7030 "`point`"
  return sideOf(side);
}
