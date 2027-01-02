// A variable of type any can hold a value of every type.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_local(): i32 {
  const value: any = 1; // @error MT1031
  return 2;
}
