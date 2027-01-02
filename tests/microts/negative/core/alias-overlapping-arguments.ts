// Two parameters name one array, and the callee writes one of them.
import type { i32 } from "@pocketjs/framework/solid/std";

const append = (into: i32[], from: readonly i32[]): void => {
  const count: i32 = from.length;
  for (let i: i32 = 0; i < count; i++) into.push(from[i]!);
};

export function case_same_array_twice(): i32[] {
  const values: i32[] = [1, 2];
  append(values, values); // @error MT7030
  return values;
}
