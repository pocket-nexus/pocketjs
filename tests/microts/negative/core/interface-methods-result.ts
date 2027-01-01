// The result of a function is an interface with a method; the class does not name the interface.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Describable {
  describe(): string;
}


class Step {
  constructor(private readonly size: i32) {}

  describe(): string {
    return `step ${this.size}`;
  }
}

function create(size: i32): Describable {
  return new Step(size); // @error MT2004
}

export function case_result(): string {
  return create(3).describe();
}
