// The parameter is written two calls down.
import type { i32 } from "@pocketjs/framework/solid/std";

const append = (values: i32[]): void => {
  values.push(0);
};

function pad(values: i32[], count: i32): i32 {
  for (let i: i32 = 0; i < count; i++) append(values);
  return values.length;
}

export function case_written_by_the_inner_function(): i32 {
  const source: i32[] = [1, 2];
  return pad(source.map((value) => value * 2), 3); // @error MT7031
}
