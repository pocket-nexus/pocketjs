// The values of each primitive type that count as false: zero, NaN, the empty string, false.
import type { f32, f64, i32, i64, u32, u8 } from "@pocketjs/framework/solid/std";

const nan: f64 = NaN;

export function case_if(): string {
  const byte: u8 = 0;
  const word: u32 = 4000000000;
  const wide: i64 = 4294967296;
  const single: f32 = 0.25;
  const text: string = "0";
  let out = "";
  if (byte) out += "u8 ";
  if (word) out += "u32 ";
  if (wide) out += "i64 ";
  if (single) out += "f32 ";
  if (text) out += "string ";
  if (nan) out += "nan ";
  return out;
}

export function case_not(): boolean[] {
  const zero: i32 = 0;
  const two: i32 = 2;
  const half: f64 = 0.5;
  const empty: string = "";
  const space: string = " ";
  const on: boolean = true;
  return [!zero, !two, !half, !nan, !empty, !space, !on];
}

export function case_not_not(): boolean[] {
  const zero: f32 = 0;
  const negative: i64 = -1;
  const text: string = "a";
  return [!!zero, !!negative, !!text, !!nan];
}

export function case_and(): boolean[] {
  const both = (count: i32, name: string): boolean => {
    if (count && name) return true;
    return false;
  };
  return [both(1, "a"), both(0, "a"), both(1, ""), both(0, "")];
}

export function case_or(): boolean[] {
  const either = (ratio: f64, name: string): boolean => {
    if (ratio || name) return true;
    return false;
  };
  return [either(0.1, ""), either(0, "a"), either(0, ""), either(nan, "")];
}

export function case_mixed_with_comparisons(): i32 {
  let accepted: i32 = 0;
  for (const count of [0, 1, 5]) {
    for (const name of ["", "x"]) if (!(count && count < 3) || name) accepted++;
  }
  return accepted;
}

export function case_ternary_and_loop(): string {
  let left: u8 = 3;
  let text = "";
  do {
    text += left ? "#" : ".";
    left--;
  } while (left);
  return text;
}
