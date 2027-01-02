import type { i32 } from "@pocketjs/framework/solid/std";
import { ITEMS, MAX_STACK, type ItemInfo, type ItemKind } from "./items.ts";
import { describeItem, itemById } from "./lookup.ts";

const sines: i32[] = [0, 49, 90, 117, 127, 117, 90, 49];

export function case_constant(): i32 {
  return MAX_STACK + 1;
}

export function case_table_row(): ItemInfo | undefined {
  return itemById(30);
}

export function case_missing_row(): ItemInfo | undefined {
  return itemById(99);
}

export function case_describe_all(): string[] {
  return ITEMS.map(describeItem);
}

export function case_count_kind(): i32 {
  const wanted: ItemKind = "weapon";
  return ITEMS.filter((item) => item.kind === wanted).length;
}

export function case_nested_table(): i32 {
  let total: i32 = 0;
  for (const item of ITEMS) for (const bonus of item.bonuses) total += bonus;
  return total;
}

export function case_number_table(): i32[] {
  const at = (angle: i32): i32 => (angle & 8 ? -1 : 1) * (sines[angle & 7] ?? 0);
  return [at(0), at(2), at(4), at(10), at(15)];
}
