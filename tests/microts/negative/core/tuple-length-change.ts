// A method that changes the length is called on a tuple.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_annotated(): i32[] {
  const t: [i32, i32, i32] = [3, 2, 1];
  t.push(4); // @error MT2001 "length of a tuple"
  return [...t];
}

export function case_rest_of_a_literal(): i32[] {
  const [first, ...rest] = [1, 2, 3];
  rest.push(first); // @error MT2001 "length of a tuple"
  return rest;
}
