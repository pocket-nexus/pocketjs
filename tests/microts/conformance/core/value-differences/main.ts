// Values the guest and native code do not agree on, each from the representation of the type.
import type { f32, f64, i32, u32 } from "@pocketjs/framework/solid/std";
import { f32 as toF32, f64 as toF64 } from "@pocketjs/framework/solid/std";

// @differs: the guest has negative zero, an integer has one zero; native value "Infinity"
export function case_zero_of_remainder(): string {
  const a: i32 = -4;
  const b: i32 = 2;
  return `${1 / toF64(a % b)}`;
}

// @differs: the guest has negative zero, an integer has one zero; native value "Infinity"
export function case_zero_negated(): string {
  const a: i32 = [0][0]!;
  return `${1 / toF64(-a)}`;
}

// @differs: the guest compares with the double 0.1; native value true
export function case_single_literal(): boolean {
  const a: f32 = toF32(0.1);
  return a === 0.1;
}

// @differs: the guest keeps the double 0.1; native value 0.10000000149011612
export function case_single_stored(): f64 {
  const a: f32 = 0.1;
  return toF64(a);
}

// @differs: the guest gives a signed number; native value 4294967295
export function case_unsigned_bits(): u32 {
  const a: u32 = 4294967295;
  return a | 0;
}

// @differs: the guest calls the function for the removed indices with undefined; native value 2
export function case_find_removed(): i32 {
  const xs: i32[] = [1, 2, 3];
  let calls: i32 = 0;
  xs.find(() => {
    calls++;
    if (xs.length > 1) xs.pop();
    return false;
  });
  return calls;
}

// @differs: the guest keeps the property c; native value {a:4,b:2}
export function case_fewer_properties(): { a: i32; b: i32 } {
  const wide = { a: 1 as i32, b: 2 as i32, c: 3 as i32 };
  const narrow: { a: i32; b: i32 } = { ...wide, a: 4 };
  return narrow;
}
