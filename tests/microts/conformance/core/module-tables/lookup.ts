import type { i32 } from "@pocketjs/framework/solid/std";
import { ITEMS, KIND_LABEL, type ItemInfo } from "./items.ts";

export function itemById(id: i32): ItemInfo | undefined {
  return ITEMS.find((item) => item.id === id);
}

export const describeItem = (item: ItemInfo): string => `${item.name} [${KIND_LABEL[item.kind]}]`;
