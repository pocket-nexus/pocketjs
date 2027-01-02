// A function gets an element of an array and the array, and removes the element before it writes it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

const drop = (items: Item[], item: Item): void => {
  items.shift();
  item.n = 9;
};

export function case_dropped(): i32 {
  const items: Item[] = [{ n: 1 }, { n: 2 }];
  drop(items, items[0]!); // @error MT7030
  return items.length;
}
