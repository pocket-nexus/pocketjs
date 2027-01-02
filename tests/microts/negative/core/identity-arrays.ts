// Two arrays are compared with !==.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_changed(): boolean {
  const before: i32[] = [1, 2];
  const after = before.map((value) => value * 1);
  if (before !== after) return true; // @error MT2040
  return false;
}
