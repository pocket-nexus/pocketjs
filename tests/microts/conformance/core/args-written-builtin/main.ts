// The arguments of an array method are evaluated in order, and a later one writes what an earlier one names.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_push(): i32[] {
  const xs: i32[] = [];
  let a: i32 = 1;
  xs.push(a, ((a = 2), 3));
  return [...xs, a];
}

export function case_fill(): i32[] {
  const xs: i32[] = [0, 0];
  let a: i32 = 1;
  xs.fill(a, ((a = 2), 0));
  return [...xs, a];
}

export function case_concat_scalar(): i32[] {
  let a: i32 = 1;
  const xs: i32[] = [0];
  return xs.concat(a, ((a = 2), 3));
}

export function case_concat_replaced(): i32[] {
  let a: i32[] = [1];
  const xs: i32[] = [0];
  return xs.concat(a, ((a = [5]), 3));
}

// `concat` copies its arguments after all of them are evaluated.
export function case_concat_popped(): i32[] {
  const a: i32[] = [1, 2, 3];
  return [0].concat(a, a.pop()!);
}

export function case_concat_pushed(): i32[] {
  const a: i32[] = [1, 2, 3];
  return [0].concat(a, a.push(9));
}

export function case_concat_receiver_popped(): i32[] {
  const a: i32[] = [1, 2, 3];
  return a.concat([7], a.pop()!);
}
