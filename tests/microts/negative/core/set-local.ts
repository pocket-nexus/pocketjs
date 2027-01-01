// Set has no native representation.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_local(): boolean {
  const seen = new Set<i32>(); // @error MT1033
  return seen.has(1);
}
