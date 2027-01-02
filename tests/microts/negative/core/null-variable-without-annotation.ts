// A variable without an annotation has the type `null` of its initialiser.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_later_number(): boolean {
  let best = null;
  for (const value of [1, 2] as i32[]) best = value; // @error MT2008
  return best === 2;
}
