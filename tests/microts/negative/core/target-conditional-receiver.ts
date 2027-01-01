// A method that changes the array is called on one of two arrays.
import type { i32 } from "@pocketjs/framework/solid/std";

const run = (first: boolean): i32[][] => {
  const left: i32[] = [1];
  const right: i32[] = [2];
  (first ? left : right).push(3); // @error MT7031
  return [left, right];
};

export function case_conditional(): i32[][] {
  return [...run(true), ...run(false)];
}
