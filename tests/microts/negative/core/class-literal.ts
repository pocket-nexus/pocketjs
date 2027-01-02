// A local has the type of a class, and its value is an object literal with the members of the class.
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

export function case_literal(): string {
  const length: Meters = { value: 3, text: () => "three" }; // @error MT2016 "an object literal is stored at type Meters"
  return length.text();
}
