// `slots[at]` names the object again only when `at` is the position of the round. In the
// first round that position is 0, in a later one it is not.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

function rounds(at: i32): i32 {
  const slots: Point[] = [{ x: 1 }, { x: 2 }];
  const held: Point = { x: 10 };
  for (let round: i32 = 0; round < 2; round++) {
    slots[at] = held;
    const taken = slots[round]!;
    slots[round] = { x: 50 };
    slots[at] = taken;
    if (round === 1) {
      slots[0] = { x: 7 };
      held.x = 5; // @error MT7030 "`held`"
      return slots[at]!.x;
    }
  }
  return 0;
}

export function case_second_round(): i32 {
  return rounds(1);
}
