// A field holds an array with room for no element.
import type { Cap, i32 } from "@pocketjs/framework/solid/std";

interface Pool {
  slots?: Cap<i32[], 0>;
  size: i32;
}

export function case_size(): i32 {
  const pool: Pool = { size: 2 }; // @error MT1038
  return pool.slots?.length ?? pool.size;
}
