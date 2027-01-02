// An array of the instances of one class is used as an array of another class with the same members.
import type { i32 } from "@pocketjs/framework/solid/std";

class Meters {
  constructor(public value: i32) {}

  text(): string {
    return `${this.value} m`;
  }
}

class Feet {
  constructor(public value: i32) {}

  text(): string {
    return `${this.value} ft`;
  }
}

const total = (lengths: readonly Meters[]): i32 => lengths.length;

export function case_array(): i32 {
  const lengths = [new Feet(3)];
  return total(lengths); // @error MT2016 "a value of class Feet is stored at type Meters"
}
