// The count of a shift in a compound assignment is the width of the type or more.
import { i32, type u8 } from "@pocketjs/framework/solid/std";

export function case_left(): i32 {
  let bits: u8 = 1;
  bits <<= 8; // @error MT2012
  return i32(bits);
}
