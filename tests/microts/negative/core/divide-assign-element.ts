// The integer is an element, divided in a callback.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_element(): i32[] {
  const values: i32[] = [10, 20];
  [0, 1].forEach((index) => {
    values[index]! /= 10; // @error MT2003
  });
  return values;
}
