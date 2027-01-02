// `as never` passes the type checker by. The value has the type it had before.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const table: f64[] = [1, 2];
const other: f64[] = table as never;
const text: string = "a" as never;

export function case_used(): i32 {
  return other.length + text.length;
}
