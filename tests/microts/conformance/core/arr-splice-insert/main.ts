import type { i32 } from "@pocketjs/framework/solid/std";

interface Card {
  rank: i32;
}

export function case_insert_at_start(): i32[] {
  const values: i32[] = [3, 4];
  values.splice(0, 0, 1, 2);
  return values;
}

export function case_insert_at_end(): i32[] {
  const values: i32[] = [1];
  values.splice(values.length, 0, 2);
  return values;
}

export function case_insert_past_the_end(): i32[] {
  const values: i32[] = [1];
  values.splice(50, 0, 2);
  return values;
}

export function case_replace_with_more(): string[][] {
  const names: string[] = ["a", "b", "c"];
  const removed = names.splice(1, 1, "x", "y", "z");
  return [names, removed];
}

export function case_replace_with_fewer(): string[][] {
  const names: string[] = ["a", "b", "c", "d"];
  const removed = names.splice(0, 3, "x");
  return [names, removed];
}

export function case_negative_start(): i32[][] {
  const values: i32[] = [1, 2, 3];
  const removed = values.splice(-1, 1, 30, 31);
  return [values, removed];
}

export function case_objects(): Card[][] {
  const hand: Card[] = [{ rank: 2 }, { rank: 5 }, { rank: 9 }];
  const played = hand.splice(1, 1, { rank: 7 });
  return [hand, played];
}

export function case_insert_sorted(): i32[] {
  const values: i32[] = [];
  for (const value of [5, 1, 4, 2]) {
    const at: i32 = values.findIndex((other) => other > value);
    values.splice(at < 0 ? values.length : at, 0, value);
  }
  return values;
}
