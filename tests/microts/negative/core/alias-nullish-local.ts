// A local names the array of the caller, or a new one when there is none, and is written.
import type { i32 } from "@pocketjs/framework/solid/std";

function collect(value: i32, into?: i32[]): i32[] {
  const out = into ?? [];
  out.push(value); // @error MT7030
  return out;
}

export function case_given_and_omitted(): i32[] {
  const own: i32[] = [1];
  collect(2, own);
  return [...own, ...collect(3)];
}
