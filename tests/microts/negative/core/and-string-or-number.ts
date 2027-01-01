// The value of `&&` in a template is the empty string or a number.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_in_a_template(): string {
  const length = (name: string): string => `length ${name && name.length}`; // @error MT1032
  return length("abc") + length("");
}
