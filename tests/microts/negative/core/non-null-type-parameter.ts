// The assertion removes `undefined` from a type parameter that any type can stand for.
import type { i32 } from "@pocketjs/framework/solid/std";

const need = <T>(value: T): NonNullable<T> => value!; // @error MT1045

export function case_need(): i32 {
  const values: (i32 | undefined)[] = [4];
  return need(values[0]);
}
