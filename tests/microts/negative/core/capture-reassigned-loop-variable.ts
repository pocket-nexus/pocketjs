// The variable of a for statement is one binding in each round, and the body assigns it after the capture.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_assigned_after_the_capture(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 6; i++) {
    readers.push(() => i);
    if (i === 2) i = 4; // @error MT7010
  }
  return readers.map((read) => read());
}
