// Each level of a tree holds a tree of a larger type.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Grow<T> {
  value: T;
  next: Grow<T[]> | null;
}

export function case_value(): i32 {
  const root: Grow<i32> = { value: 1, next: { value: [2], next: null } }; // @error MT1042
  return root.value;
}
