// The argument is the new array a call returned.
import type { i32 } from "@pocketjs/framework/solid/std";

const numbers = (): i32[] => [3, 1, 2];

function clear(values: i32[]): void {
  while (values.length > 0) values.pop();
}

export function case_result_of_a_function(): void {
  clear(numbers()); // @error MT7031
}
