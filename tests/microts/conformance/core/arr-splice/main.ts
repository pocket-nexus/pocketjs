import type { i32 } from "@pocketjs/framework/solid/std";

const digits = (): i32[] => [0, 1, 2, 3, 4, 5];

export function case_remove_range(): i32[][] {
  const values = digits();
  const removed = values.splice(1, 2);
  return [removed, values];
}

export function case_remove_to_the_end(): i32[][] {
  const values = digits();
  const removed = values.splice(4);
  return [removed, values];
}

export function case_negative_start(): i32[][] {
  const values = digits();
  const removed = values.splice(-2, 1);
  return [removed, values];
}

export function case_count_is_clipped(): i32[][] {
  const values = digits();
  const removed = values.splice(3, 100);
  return [removed, values];
}

export function case_remove_nothing(): i32[][] {
  const values = digits();
  const removed = values.splice(2, 0);
  return [removed, values];
}

export function case_insert(): i32[] {
  const values = digits();
  values.splice(1, 0, 10, 11);
  return values;
}

export function case_replace(): i32[][] {
  const values = digits();
  const removed = values.splice(0, 3, 9);
  return [removed, values];
}

export function case_insert_spread(): i32[] {
  const values: i32[] = [1, 5];
  const middle: i32[] = [2, 3, 4];
  values.splice(1, 0, ...middle);
  return values;
}

export function case_result_ignored(): string[] {
  const names: string[] = ["a", "b", "c"];
  names.splice(1, 1);
  return names;
}
