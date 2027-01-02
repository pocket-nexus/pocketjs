// The tuple type without elements.
import type { i32 } from "@pocketjs/framework/solid/std";
import { equals } from "@pocketjs/framework/solid/std";

export function case_length(): i32 {
  const none: [] = [];
  return none.length;
}

export function case_equals(): boolean {
  const none: [] = [];
  return equals(none, []);
}

export function case_spread(): i32[] {
  const none: [] = [];
  return [...none, 1];
}
