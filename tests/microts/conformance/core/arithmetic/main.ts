import { i32, idiv, imod, type f64 } from "@pocketjs/framework/solid/std";

let total: i32 = 0;
export let calls: i32 = 0;
export const probes = ["calls"];

function add(a: i32, b: i32): i32 {
  calls += 1;
  return a + b;
}

export function case_integers(): i32 {
  total = add(2, 3);
  total += add(-10, 4);
  return total * 7;
}

export function case_division(): i32[] {
  return [idiv(17, 5), idiv(-17, 5), imod(17, 5), i32(total)];
}

export function case_floats(): f64[] {
  const third: f64 = 1.0 / 3.0;
  const zero: f64 = 0.0;
  return [third, 1.5 * 2.0, -zero, 1e21, 1e-7];
}

// @native-only: the sum exceeds 2^31 - 1, which a guest number holds without wrapping; native value -2147483648
export function case_wrap(): i32 {
  const max: i32 = 2147483647;
  return max + total + 2;
}
