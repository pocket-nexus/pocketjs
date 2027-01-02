// A local has the type of a class, and its value is an instance of another class with the same members.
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

export function case_local(): string {
  const length: Meters = new Feet(3); // @error MT2016 "a value of class Feet is stored at type Meters"
  return length.text();
}
