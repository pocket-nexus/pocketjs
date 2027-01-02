// A getter gives another value at each read.
import type { i32 } from "@pocketjs/framework/solid/std";

class Dice {
  sides: i32 = 6;

  get roll(): i32 | undefined {
    return Math.random() < 0.5 ? undefined : this.sides;
  }
}

export function case_roll(): i32 {
  const dice = new Dice();
  if (dice.roll === undefined) return 0;
  return dice.roll; // @error MT7033
}
