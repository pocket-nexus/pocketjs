// The type of a parameter has two call signatures.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Show {
  (value: i32): string;
  (value: string): string;
}

const both = (show: Show): string => show(1) + show("a"); // @error MT1043

export function case_both(): string {
  return both(() => "x");
}
