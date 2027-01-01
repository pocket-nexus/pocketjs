// The second name is a field of an object literal.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

export function case_written_after_the_store(): i32 {
  const at: Point = { x: 0, y: 0 };
  const unit: { name: string; at: Point } = { name: "u", at };
  at.x = 6; // @error MT7030
  return unit.at.x;
}
