// A call between the two uses of a position can write the field that holds it, so the element
// that is replaced can be another one than the one that was taken.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

class Line {
  readonly items: Item[] = [{ n: 1 }, { n: 2 }];
  at: i32 = 0;

  private advance(by: i32): void {
    if (by > 0) this.at = this.at + by;
  }

  take(by: i32): Item {
    const item = this.items[this.at]!;
    this.advance(by);
    this.items[this.at] = { n: 9 };
    return item;
  }
}

export function case_field_written_by_call(): i32 {
  const line = new Line();
  const item = line.take(1);
  item.n = 5; // @error MT7030 "`line.items[…]`"
  return line.items[0]!.n;
}
