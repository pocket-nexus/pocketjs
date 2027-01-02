// A field has the type of a class, and its value is an instance of another class with the same members.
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

interface Board {
  width: Meters;
}

export function case_field(): string {
  const board: Board = { width: new Meters(1) };
  board.width = new Feet(3); // @error MT2016 "a value of class Feet is stored at type Meters"
  return board.width.text();
}
