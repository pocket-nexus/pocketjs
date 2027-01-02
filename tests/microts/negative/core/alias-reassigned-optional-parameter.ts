// An optional parameter is assigned with `=` instead of `??=`, and then written.
import type { i32 } from "@pocketjs/framework/solid/std";

function count(value: i32, into?: i32[]): i32 {
  into = into ?? []; // @error MT7030
  into.push(value);
  return into.length;
}

export function case_given_and_omitted(): i32[] {
  const own: i32[] = [7, 8];
  return [count(1), count(1, own), own.length];
}
