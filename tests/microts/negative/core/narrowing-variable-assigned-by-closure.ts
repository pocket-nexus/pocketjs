// A narrowed variable is assigned by a function that captured it.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_captured_variable(): i32 {
  let left: i32 | undefined = 1;
  const clear = (): void => {
    left = undefined;
  };
  left = 2;
  clear();
  return left; // @error MT7033
}
