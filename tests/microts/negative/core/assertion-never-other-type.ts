// `as never` passes the type checker by, and the values have another type than the variable.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_elements(): i32 {
  // @error-next-line MT2008 "string"
  const texts: string[] = [1] as never;
  return texts.length;
}
