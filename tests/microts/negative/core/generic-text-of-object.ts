// A generic function writes its parameter in a template, and a call passes an object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
}

const quoted = <T>(value: T): string => `"${value}"`; // @error MT7042

export function case_quoted(): string {
  const point: Point = { x: 1 };
  return quoted(3 as i32) + quoted(point);
}
