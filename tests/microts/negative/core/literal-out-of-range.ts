// A negative constant is an element of an array of bytes.
import type { u8 } from "@pocketjs/framework/solid/std";

export function case_bytes(): u8[] {
  return [0, 255, -1]; // @error MT2006
}
