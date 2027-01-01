// The count of a shift is the width of the type or more, which JavaScript does not compute at that width.
import { i32, type u8, type u16 } from "@pocketjs/framework/solid/std";

export function case_left(): i32 {
  const high: u8 = 0x12;
  const word = high << 8; // @error MT2012
  return i32(word);
}

export function case_right(): i32 {
  const word: u16 = 0x1234;
  return i32(word >> 16); // @error MT2012
}

export function case_unsigned_right(): i32 {
  const value: i32 = 7;
  return i32(value >>> 32); // @error MT2012
}
