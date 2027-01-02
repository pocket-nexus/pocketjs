// A field of a generic interface excludes `undefined` from a type parameter that any type can stand for.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Held<T> {
  value: NonNullable<T>;
  at: i32;
}

const place = <T>(held: Held<T>): i32 => held.at; // @error MT1045

export function case_place(): i32 {
  return place<i32 | undefined>({ value: 1, at: 4 });
}
