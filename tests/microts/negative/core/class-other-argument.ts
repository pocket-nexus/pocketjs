// The parameter has the type of a class, and the argument is an instance of another class with the same members.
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

const label = (length: Meters): string => `length ${length.text()}`;

export function case_argument(): string {
  return label(new Feet(3)); // @error MT2016 "a value of class Feet is stored at type Meters"
}
