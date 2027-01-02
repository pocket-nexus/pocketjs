// A built-in that throws on its argument stops the program.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const count = (n: i32): i32 => n - 2;

export function case_trap_repeat(): string {
  return "ab".repeat(count(1));
}

export function case_trap_to_fixed(): string {
  const x: f64 = 1.5;
  return x.toFixed(count(103));
}

export function case_trap_to_fixed_negative(): string {
  const x: f64 = 1.5;
  return x.toFixed(count(1));
}

export function case_trap_radix(): string {
  const n: i32 = 9;
  return n.toString(count(3));
}

export function case_trap_radix_large(): string {
  const n: i32 = 9;
  return n.toString(count(39));
}

export function case_within_range(): string[] {
  const x: f64 = 1.5;
  const n: i32 = 35;
  return ["ab".repeat(count(2)), "ab".repeat(count(4)), x.toFixed(count(2)), x.toFixed(count(6)), n.toString(count(4)), n.toString(count(38))];
}

// @native-only: the guest gives NaN, which an integer has not; native trap
export function case_char_code_outside(): i32 {
  return "ab".charCodeAt(count(7));
}

// @native-only: the guest gives NaN, which an integer has not; native trap
export function case_char_code_before(): i32 {
  return "ab".charCodeAt(count(1));
}
