// The function writes its parameter, and the argument is one of two objects.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}

const bump = (target: Box): void => {
  target.count += 1;
};


const run = (first: boolean): i32[] => {
  const a: Box = { count: 1 };
  const b: Box = { count: 2 };
  bump(first ? a : b); // @error MT7031
  return [a.count, b.count];
};

export function case_conditional(): i32[] {
  return [...run(true), ...run(false)];
}
