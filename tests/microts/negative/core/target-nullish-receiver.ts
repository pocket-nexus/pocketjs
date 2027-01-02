// A method that changes the array is called on an element, or on another array when it is absent.
import type { i32 } from "@pocketjs/framework/solid/std";

const add = (groups: i32[][], other: i32[], group: i32, value: i32): void => {
  (groups[group] ?? other).push(value); // @error MT7031
};

export function case_nullish(): i32[] {
  const groups: i32[][] = [[], []];
  const other: i32[] = [];
  add(groups, other, 1, 5);
  add(groups, other, 7, 6);
  return [groups[1]!.length, other.length];
}
