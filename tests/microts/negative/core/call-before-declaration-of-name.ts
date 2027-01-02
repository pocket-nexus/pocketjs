// A function is called above the constant it reads, and the constant names an element.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  n: i32;
}

export function case_element(): i32 {
  const all: Point[] = [{ n: 1 }];
  const r = next(3);
  const base = all[0]!; // @error MT7090 "\"base\""
  base.n = 4;
  return r + all[0]!.n;
  function next(n: i32): i32 {
    return n > 100 ? base.n : n + 1;
  }
}
