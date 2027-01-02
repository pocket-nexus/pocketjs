// A member of an enumeration is the length of a text, and the enumeration is the type of an optional field.
import type { i32 } from "@pocketjs/framework/solid/std";

enum Part {
  None = 0,
  Name = "name".length,
}

interface Row {
  part?: Part;
  at: i32;
}

export function case_row(): i32 {
  const row: Row = { at: 2 }; // @error MT1044
  return row.at;
}
