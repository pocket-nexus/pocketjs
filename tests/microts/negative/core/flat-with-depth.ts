// `flat` takes two levels apart.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_flat(): i32 {
  const values: i32[][][] = [[[1], [2]], [[3]]];
  return values.flat(2).length; // @error MT2001 "flat"
}
