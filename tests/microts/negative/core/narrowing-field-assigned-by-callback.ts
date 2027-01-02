// A callback between the test and the use assigns the narrowed field.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Counter {
  left?: i32;
}

export function case_library_callback(): i32 {
  const counter: Counter = { left: 1 };
  if (counter.left === undefined) return 0;
  [1, 2].forEach((n: i32) => {
    if (n > 1) counter.left = undefined;
  });
  return counter.left; // @error MT7033
}

function twice(run: () => void): void {
  run();
  run();
}

export function case_own_callback(): i32 {
  const counter: Counter = { left: 1 };
  if (counter.left === undefined) return 0;
  twice(() => {
    counter.left = undefined;
  });
  return counter.left; // @error MT7033
}
