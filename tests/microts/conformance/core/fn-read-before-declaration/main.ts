// A function is called above the declaration of a variable it names.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_not_read(): i32 {
  const r = f(3);
  const base: i32 = 1;
  return r + base;
  function f(n: i32): i32 {
    return n > 100 ? base : n + 1;
  }
}

export function case_call_not_reached(): i32 {
  let r: i32 = 0;
  if (r > 0) r = f(3);
  const base: i32 = 1;
  r += f(1);
  return r;
  function f(n: i32): i32 {
    return n + base;
  }
}
