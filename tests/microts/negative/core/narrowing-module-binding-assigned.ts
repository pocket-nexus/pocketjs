// A module-level variable is narrowed, and a function called before the use assigns it.
import type { i32 } from "@pocketjs/framework/solid/std";

let selected: i32 | undefined = 1;

function clear(): void {
  selected = undefined;
}

function clearLater(): void {
  clear();
}

export function case_module_binding(): i32 {
  if (selected === undefined) return 0;
  clearLater();
  return selected; // @error MT7033
}
