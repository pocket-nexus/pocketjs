// A parameter gets another array in a function that also writes the array it was given.
import type { i32 } from "@pocketjs/framework/solid/std";

function restart(values: i32[]): i32 {
  values = []; // @error MT7030
  values.push(1);
  return values.length;
}

function finish(values: i32[]): i32 {
  values.push(0);
  values = []; // @error MT7030
  return values.length;
}

export function case_assigned_before_and_after_the_write(): i32[] {
  const values: i32[] = [5, 6];
  return [restart(values), finish(values), ...values];
}
