// An array of numbers gets a second name of a type that admits `null`, and `null` is appended.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_wider_elements(): i32 {
  const plain: i32[] = [1];
  const open: (i32 | null)[] = plain;
  open.push(null); // @error MT7030
  return plain.length;
}
