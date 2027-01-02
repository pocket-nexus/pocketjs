// A field of one of two objects is assigned.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}


const run = (first: boolean): i32[] => {
  const boxes: { a: Box; b: Box } = { a: { count: 1 }, b: { count: 2 } };
  (first ? boxes.a : boxes.b).count = 9; // @error MT7031
  return [boxes.a.count, boxes.b.count];
};

export function case_conditional(): i32[] {
  return [...run(true), ...run(false)];
}
