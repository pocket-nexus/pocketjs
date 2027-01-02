// A spread that is made in one case alone has a required property whose value can be undefined. Whether
// it replaces the earlier value depends on the case.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  a: i32 | undefined;
  c: i32;
}

const row: Row = { a: 1, c: 3 };
const absent: { a: i32 | undefined } = { a: undefined };

export function case_objects(): Row {
  return { ...row, ...(row.c === 3 ? absent : { c: 5 }) }; // @error MT2001 "`a`"
}

export function case_literal(): Row {
  return { ...row, ...(row.c === 3 ? { a: undefined } : {}) }; // @error MT2001 "`a`"
}
