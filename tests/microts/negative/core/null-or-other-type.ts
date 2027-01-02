// `??` gives an object or a number.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}

const boxOr = (box: Box | null, other: i32) => box ?? other; // @error MT2008

export function case_number(): boolean {
  return typeof boxOr(null, 1) === "number";
}
