// Map has no native representation.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_local(): i32 {
  const ages = new Map<string, i32>(); // @error MT1033
  return ages.size;
}
