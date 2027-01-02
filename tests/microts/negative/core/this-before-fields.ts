// A constructor calls a method before each field has a value.
import type { i32 } from "@pocketjs/framework/solid/std";

class Counter {
  size: i32;

  constructor(start: i32) {
    this.report(); // @error MT2011
    this.size = start;
  }

  report(): i32 {
    return this.size;
  }
}

export function case_size(): i32 {
  return new Counter(3).size;
}
