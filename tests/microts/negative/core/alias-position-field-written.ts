// The position of the replaced element is another one than that of the element that was
// taken: the field that holds it has been written in between. Both stay in the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

class Line {
  readonly items: Item[] = [{ n: 1 }, { n: 2 }];
  at: i32 = 0;

  take(next: i32): Item {
    const item = this.items[this.at]!;
    this.at = next;
    this.items[this.at] = { n: 9 };
    return item;
  }
}

export function case_field_written(): i32 {
  const line = new Line();
  const item = line.take(1);
  item.n = 5; // @error MT7030 "`line.items[…]`"
  return line.items[0]!.n;
}
