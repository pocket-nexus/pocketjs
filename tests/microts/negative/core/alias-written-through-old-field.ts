// An object is kept in an array, and one of its fields gets another object under the first name.
// The write through the array goes to the new object, although nothing is read through the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

interface Player {
  at: Point;
}

export function case_written_through_old_field(): i32 {
  const place: Point = { x: 2 };
  const player: Player = { at: { x: 1 } };
  const scene: Player[] = [player];
  player.at = place; // @error MT7030 "`player`"
  scene[0]!.at.x = 9;
  return place.x;
}
