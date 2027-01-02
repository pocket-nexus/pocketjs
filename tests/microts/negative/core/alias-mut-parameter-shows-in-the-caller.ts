// The host calls the function, which keeps its argument and then writes the object it kept.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

const kept: Item[] = [];

export function keep(item: Item): void {
  kept.push(item);
  kept[0]!.n = 9; // @error MT7030
}

export function case_kept(): i32 {
  return kept.length;
}
