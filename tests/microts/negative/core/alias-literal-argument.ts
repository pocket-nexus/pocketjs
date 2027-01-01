// The object is a field of a literal, and the callee writes through the literal.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}


const move = (unit: Unit): void => {
  unit.at.x += 1;
};

export function case_written_below_a_literal(): i32 {
  const at: Point = { x: 5, y: 5 };
  move({ name: "u", at }); // @error MT7030
  return at.x;
}
