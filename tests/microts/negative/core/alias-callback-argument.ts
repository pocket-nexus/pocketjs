// A callback writes the array that the function around it reads.
import type { i32 } from "@pocketjs/framework/solid/std";

function each(values: readonly i32[], action: (value: i32) => void): void {
  const count: i32 = values.length;
  for (let i: i32 = 0; i < count; i++) action(values[i]!);
}

export function case_array_grows_while_it_is_read(): i32[] {
  const values: i32[] = [1, 2];
  each(values, (value) => { // @error MT7030
    values.push(value * 10);
  });
  return values;
}
