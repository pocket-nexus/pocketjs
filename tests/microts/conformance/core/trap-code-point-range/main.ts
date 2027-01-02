// A number that is no code point.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_largest(): string {
  const n: i32 = 1114111;
  return String.fromCodePoint(n);
}

export function case_trap_above(): string {
  const n: i32 = 1114112;
  return String.fromCodePoint(n);
}

export function case_trap_negative(): string {
  const n: i32 = -1;
  return String.fromCodePoint(n);
}

export function case_trap_second(): string {
  const n: i32 = 0x110000;
  return String.fromCodePoint(65, n);
}
