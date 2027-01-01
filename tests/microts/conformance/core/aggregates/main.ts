import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  label: string;
  count: i32;
  note?: string;
}

export let items: Item[] = [];
export const probes = ["items"];

export function case_push(): void {
  items.push({ label: "b", count: 2, note: "two" });
  items.push({ label: "a", count: 1 });
}

export function case_sum(): i32 {
  let sum: i32 = 0;
  for (const item of items) sum += item.count;
  return sum;
}

export function case_find(): Item | undefined {
  return items.find((item) => item.count === 1);
}

export function case_missing(): Item | undefined {
  return items.find((item) => item.count === 9);
}
