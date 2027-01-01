// A method that writes `this` is called on an optional instance, or on another one.
import type { i32 } from "@pocketjs/framework/solid/std";

class Lamp {
  level: i32 = 0;

  raise(amount: i32): void {
    this.level += amount;
  }
}

export function case_or(): i32[] {
  const room: { lamp?: Lamp; ceiling: Lamp } = { ceiling: new Lamp() };
  (room.lamp || room.ceiling).raise(3); // @error MT7031
  return [room.ceiling.level, room.lamp?.level ?? -1];
}
