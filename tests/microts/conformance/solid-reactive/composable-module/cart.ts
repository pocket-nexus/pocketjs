import { createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  name: string;
  price: i32;
}

const [items, setItems] = createSignal<Item[]>([]);

export const size = (): i32 => items().length;
export const total = createMemo<i32>(() => items().reduce((sum: i32, item) => sum + item.price, 0));
export const names = (): string => items().map((item) => item.name).join(",");

export function add(name: string, price: i32): void {
  setItems([...items(), { name, price }]);
}
export function remove(name: string): void {
  setItems(items().filter((item) => item.name !== name));
}
