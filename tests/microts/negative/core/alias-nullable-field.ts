// A nullable field and the property of another object hold one object, which is then written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}
interface Holder {
  box: Box | null;
}

export function case_stored_twice(): i32 {
  const first: Holder = { box: { count: 1 } };
  const { box } = first;
  const second: Holder = { box };
  if (box !== null) box.count = 9; // @error MT7030
  return second.box?.count ?? 0;
}
