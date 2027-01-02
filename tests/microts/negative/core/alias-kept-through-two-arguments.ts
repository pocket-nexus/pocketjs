// A method gets an array of its own object, writes through both names of it where they do not
// meet, and returns one element under the two names. The caller writes one and reads the other.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

interface Found {
  given: Item;
  own: Item;
}

class Store {
  lookups: i32 = 0;
  readonly items: Item[] = [{ n: 5 }, { n: 6 }];

  find(among: Item[]): Found {
    this.lookups = 1;
    among[1]!.n = 7;
    return { given: among[0]!, own: this.items[0]! };
  }
}

export function case_kept_through_two_arguments(): i32 {
  const store = new Store();
  const found = store.find(store.items);
  found.given.n = 9; // @error MT7030 "`found.own`"
  return found.own.n;
}
