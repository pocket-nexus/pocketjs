// A function value returns a part of its argument, and the result is written.
// The part keeps its name in the argument.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}

const write = (part: (unit: Unit) => Point, unit: Unit): void => {
  part(unit).x = 5;
};

export function case_parameter(): Unit {
  const unit: Unit = { name: "a", at: { x: 1, y: 1 } };
  write((one) => one.at, unit); // @error MT7030 "unit.at"
  return unit;
}

const parts: ((unit: Unit) => Point)[] = [(unit) => unit.at, (unit) => ({ x: unit.at.y, y: 0 })];

export function case_element(): Unit {
  const unit: Unit = { name: "a", at: { x: 1, y: 1 } };
  const part = parts[0]!(unit);
  part.x = 5; // @error MT7030 "unit.at"
  return unit;
}
