// The call replaces the object around the narrowed field.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Holder {
  inner: { left?: i32 };
}

function reset(holder: Holder): void {
  holder.inner = {};
}

export function case_field_of_a_replaced_object(): i32 {
  const holder: Holder = { inner: { left: 1 } };
  if (holder.inner.left === undefined) return 0;
  reset(holder);
  return holder.inner.left; // @error MT7033
}
