import type { i32 } from "@pocketjs/framework/solid/std";

export function case_push_two(): i32[] {
  const values: i32[] = [1];
  values.push(2, 3);
  return values;
}

export function case_push_spread(): i32[] {
  const values: i32[] = [1];
  const more: i32[] = [2, 3, 4];
  values.push(...more);
  return values;
}

export function case_push_mixed(): i32[] {
  const values: i32[] = [];
  const more: i32[] = [2, 3];
  values.push(1, ...more, 4);
  return values;
}

export function case_unshift_keeps_argument_order(): i32[] {
  const values: i32[] = [3];
  values.unshift(1, 2);
  return values;
}

export function case_push_result(): i32[] {
  const values: i32[] = [1, 2];
  const length: i32 = values.push(3);
  return [length, values.length];
}
