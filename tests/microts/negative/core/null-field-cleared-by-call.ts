// A call after the test stores `null` in the tested field.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}
interface Holder {
  box: Box | null;
}

const clear = (holder: Holder): void => {
  holder.box = null;
};

export function case_cleared(): i32 {
  const holder: Holder = { box: { count: 1 } };
  if (holder.box !== null) {
    clear(holder);
    return holder.box.count; // @error MT7033
  }
  return 0;
}
