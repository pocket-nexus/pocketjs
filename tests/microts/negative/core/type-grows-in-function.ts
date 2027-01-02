// A function returns a function whose type is larger.
import type { i32 } from "@pocketjs/framework/solid/std";

type Wrap<T> = (value: T) => Wrap<[T, T]> | null;

const wrap: Wrap<i32> = () => null; // @error MT1042

export function case_end(): boolean {
  return wrap(1) === null;
}
