import type { i32 } from "@pocketjs/framework/solid/std";

export type ItemKind = "weapon" | "potion";

export interface ItemInfo {
  readonly id: i32;
  readonly name: string;
  readonly kind: ItemKind;
  readonly bonuses: readonly i32[];
}

export const MAX_STACK: i32 = 99;

export const ITEMS: readonly ItemInfo[] = [
  { id: 10, name: "sword", kind: "weapon", bonuses: [5, 1] },
  { id: 20, name: "elixir", kind: "potion", bonuses: [] },
  { id: 30, name: "axe", kind: "weapon", bonuses: [7] },
];

export const KIND_LABEL: Record<ItemKind, string> = { weapon: "Weapon", potion: "Potion" };
