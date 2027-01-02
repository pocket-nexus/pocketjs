// `as` gives an object literal a type with more properties.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  kind: string;
  size: i32;
  bar: boolean;
}

export function case_missing(): string {
  const row = { kind: "a", size: 2 } as Row; // @error MT2008 "`bar`"
  return row.kind;
}

export function case_empty(): i32 {
  const count = {} as Record<"red" | "green", i32>; // @error MT2008 "`green`, `red`"
  count.red = 1;
  count.green = 2;
  return count.red + count.green;
}
