// An object is a part of a template.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

export function case_text(): string {
  const point: Point = { x: 1 };
  return `at ${point}`; // @error MT2013
}
