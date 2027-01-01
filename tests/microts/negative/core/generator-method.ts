// The generator is a method of a class.
import type { i32 } from "@pocketjs/framework/solid/std";

class Range {
  limit: i32 = 3;

  *values() { // @error MT2001 "generator"
    for (let i: i32 = 0; i < this.limit; i++) yield i;
  }
}

export function case_other_member_is_used(): i32 {
  return new Range().limit;
}
