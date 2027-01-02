// An optional field is a generic function.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Tools {
  same?: <T>(value: T) => T;
  size: i32;
}

export function case_size(): i32 {
  const tools: Tools = { size: 3 }; // @error MT1039
  return tools.size;
}
