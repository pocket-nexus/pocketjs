// The first argument is an element that the callee writes, and the second one removes the element.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

const add = (to: Item, from: Item): void => {
  to.n += 1;
  to.n += from.n;
};

export function case_added(): Item[] {
  const items: Item[] = [{ n: 1 }, { n: 2 }];
  add(items[0]!, items.shift()!); // @error MT7030
  return items;
}
