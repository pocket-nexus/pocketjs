// Two generic functions call each other, and one of them wraps the value.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box<T> {
  value: T;
}

function even<T>(value: T, n: i32): boolean {
  return n === 0 ? true : odd({ value }, n - 1);
}

function odd<T>(value: Box<T>, n: i32): boolean {
  return n === 0 ? false : even(value, n - 1); // @error MT7040
}

export function case_even(): boolean {
  return even("a", 4);
}
