// `throw` inside a callback ends the whole call, not the callback.
import type { i32 } from "@pocketjs/framework/solid/std";

const values: i32[] = [1, 2, 3];

export let visited: i32[] = [];
export const probes = ["visited"];

export function case_trap_in_map(): i32[] {
  return values.map((value) => {
    if (value === 2) throw new Error("two");
    return value;
  });
}

export function case_trap_in_for_each(): void {
  values.forEach((value) => {
    console.log("visit", value);
    visited.push(value);
    if (value === 2) throw new Error("two");
  });
}

export function case_visited(): i32 {
  return visited.length;
}

export function case_trap_in_a_user_callback(): i32 {
  const sumOf = (times: i32, term: (index: i32) => i32): i32 => {
    let sum: i32 = 0;
    for (let i: i32 = 0; i < times; i++) sum += term(i);
    return sum;
  };
  return sumOf(5, (index) => {
    if (index === 4) throw new Error("four");
    return index;
  });
}

export function case_trap_in_a_stored_closure(): i32 {
  const check = (limit: i32): ((value: i32) => i32) => (value) => {
    if (value > limit) throw new Error(`${value} > ${limit}`);
    return value;
  };
  const small = check(3);
  return small(3) + small(4);
}

export function case_callback_does_not_throw(): i32[] {
  return values.map((value) => {
    if (value > 3) throw new Error("large");
    return value * 2;
  });
}
