// An accessor property is narrowed, and a call changes what its getter reads.
import type { i32 } from "@pocketjs/framework/solid/std";

class Picker {
  counts: i32[] = [1, 2];
  at: i32 = 0;

  get current(): i32 | undefined {
    return this.counts[this.at];
  }

  next(): void {
    this.at++;
  }

  value(): i32 {
    if (this.current === undefined) return 0;
    this.next();
    this.next();
    return this.current; // @error MT7033
  }
}

export function case_value(): i32 {
  return new Picker().value();
}
