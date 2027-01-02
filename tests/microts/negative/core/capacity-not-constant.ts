// The capacity of a text is a type without one value.
import type { Cap, i32 } from "@pocketjs/framework/solid/std";

const size = (text: Cap<string, number>): i32 => text.length; // @error MT1038

export function case_size(): i32 {
  return size("ab");
}
