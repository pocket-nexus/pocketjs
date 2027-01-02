// A function that also has a property.
import type { i32 } from "@pocketjs/framework/solid/std";

type Counted = ((n: i32) => i32) & { calls: i32 };

const run = (f?: Counted): i32 => (f === undefined ? 0 : f(1) + f.calls); // @error MT1034

export function case_run(): i32 {
  return run();
}
