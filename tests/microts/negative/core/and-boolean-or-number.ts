// The value of `&&` is a boolean or a number.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_local(): string {
  const label = (shown: boolean, count: i32): string => {
    const value = shown && count; // @error MT1032
    return value ? "some" : "none";
  };
  return label(true, 3) + label(false, 3);
}
