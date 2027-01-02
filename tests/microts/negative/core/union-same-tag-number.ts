// The tags are members of two enumerations with the same number.
import type { i32 } from "@pocketjs/framework/solid/std";

enum Shape {
  Dot,
  Line,
}

enum Mark {
  Cross,
  Ring,
}

type Item = { tag: Shape.Dot; at: i32 } | { tag: Mark.Cross };

export function case_items(): i32 {
  const items: Item[] = [{ tag: Shape.Dot, at: 2 }, { tag: Mark.Cross }]; // @error MT1036
  return items.length as i32;
}
