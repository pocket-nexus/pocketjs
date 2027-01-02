// One type argument of two appears in no parameter.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Found<T, E> {
  value: T;
  errors: E[];
}

const found = <T, E>(value: T): Found<T, E> => ({ value, errors: [] });

export function case_found(): i32 {
  return found(3 as i32).value; // @error MT2005
}
