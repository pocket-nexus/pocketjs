// An enumeration with a computed member is the type of a parameter, and its members are used.
import type { i32 } from "@pocketjs/framework/solid/std";

const width = (): i32 => 4;

enum Size {
  Small = 1,
  Wide = width(),
}

const isWide = (size: Size): boolean => size === Size.Wide; // @error MT1044

export function case_wide(): boolean {
  return isWide(Size.Small);
}
