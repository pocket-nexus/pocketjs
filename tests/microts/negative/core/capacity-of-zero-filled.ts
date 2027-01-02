// A literal without elements is stored at a type with room for no element.
import type { Cap, i32 } from "@pocketjs/framework/solid/std";

interface Pool {
  slots: Cap<i32[], 0>;
}

const pool: Pool = { slots: [] }; // @error MT1038

export function case_slots(): i32 {
  return pool.slots.length;
}
