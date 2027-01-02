// A function returns an element of its argument, and a local that names it is written after the array lost it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

const first = (items: Item[]): Item => {
  const item = items[0]!;
  items.pop(); // @error MT7030
  item.n += 1;
  return item;
};

export function case_first(): i32 {
  const items: Item[] = [{ n: 1 }, { n: 2 }];
  first(items).n = 5;
  return items[0]!.n;
}
