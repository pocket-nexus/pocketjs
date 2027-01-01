// A number with a fraction is written in another base.
import type { f64 } from "@pocketjs/framework/solid/std";

export function case_exact_fraction(): string[] {
  const value: f64 = 10.5;
  return [value.toString(2), value.toString(10)]; // @error MT2001 "radix"
}
