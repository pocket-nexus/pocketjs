// A plain number array is a list of fractions for the compiler, and the callee takes integers.
import type { i32 } from "@pocketjs/framework/solid/std";

const count = (values: i32[]): i32 => {
  values.push(1);
  return values.length;
};

export function case_count(): i32 {
  const values: number[] = [1, 2];
  return count(values); // @error MT2007
}
