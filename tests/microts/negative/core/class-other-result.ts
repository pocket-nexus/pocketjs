// A function returns an instance of a class where its result has the type of another class with the same members.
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

const shortest = (): Meters => {
  return new Feet(3); // @error MT2016 "a value of class Feet is stored at type Meters"
};

export function case_result(): string {
  return shortest().text();
}
