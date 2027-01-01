// The set is a parameter of a function that nothing calls.
import type { i32 } from "@pocketjs/framework/solid/std";

export function contains(seen: ReadonlySet<string>, name: string): boolean { // @error MT1033
  return seen.has(name);
}

export function case_function_is_not_called(): i32 {
  return 1;
}
