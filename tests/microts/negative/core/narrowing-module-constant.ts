// The narrowed place starts at a module constant that names a part of another one, and the write goes
// through the other name.
import type { i32 } from "@pocketjs/framework/solid/std";

const outer: { part: { item: { n: i32 } | undefined } } = { part: { item: { n: 1 } } };
const part = outer.part;

export function case_other_name(): i32 {
  if (part.item !== undefined) {
    outer.part.item = undefined;
    return part.item.n; // @error MT7033 "part.item"
  }
  return 0;
}
