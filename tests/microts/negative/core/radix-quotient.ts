// The quotient of two integers is a float, also when it has no fraction.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_division(): string {
  const value: i32 = 510;
  return (value / 2).toString(16); // @error MT2001 "radix"
}
