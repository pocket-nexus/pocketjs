// Nothing in the call or around it says which type the array holds.
import type { i32 } from "@pocketjs/framework/solid/std";

const make = <T>(): T[] => [];

export function case_length(): i32 {
  const values = make(); // @error MT2005
  return values.length;
}
