// The function writes a parameter that admits both absent values, and the argument is a whole object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}

const bump = (target: Box | null | undefined): void => {
  if (target != null) target.count += 1;
};

export function case_whole_object(): i32 {
  const box: Box = { count: 1 };
  bump(box); // @error MT7030
  return box.count;
}
