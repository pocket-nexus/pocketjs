// The elements of a tuple convert to the element types of another tuple, or of an array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point { x: i32; y: i32 }
interface Named { x: i32; y: i32; name: string }

const named = (x: i32): Named => ({ x, y: x + 1, name: `p${x}` });

export function case_same_types(): i32 {
  const two = (): [Named, Named] => [named(1), named(2)];
  const sum = (ps: readonly [Point, Point]): i32 => ps[0].x + ps[1].y;
  return sum(two());
}

export function case_to_options(): string {
  const two = (): [i32, i32] => [1, 2];
  const show = (ps: readonly [i32 | undefined, i32 | undefined]): string => `${ps[0]} ${ps[1]}`;
  return show(two());
}

export function case_literal_sets(): string {
  const two = (): ["a" | "b", "a" | "b"] => ["a", "b"];
  const show = (ps: readonly [string, string]): string => ps[0] + ps[1];
  return show(two());
}

export function case_to_array(): i32 {
  const three = (): [Named, Named, Named] => [named(1), named(2), named(3)];
  const sum = (ps: readonly Point[]): i32 => ps.reduce((s, p) => s + p.x, 0);
  return sum(three());
}

export function case_mixed(): string {
  const two = (): [Named, i32] => [named(4), 5];
  const show = (t: readonly [Point, i32 | null]): string => `${t[0].y}${t[1]}`;
  return show(two());
}
