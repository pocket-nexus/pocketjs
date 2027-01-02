// A method writes the element it gets, and uses the array of the element through `this`.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

class World {
  readonly items: Item[] = [{ n: 1 }, { n: 2 }];
  total: i32 = 0;

  private addFirst(one: Item): void {
    one.n += this.items[0]!.n;
  }

  private addAll(one: Item): void {
    one.n = this.sum();
  }

  private sum(): i32 {
    return this.items.reduce((sum, { n }) => sum + n, 0);
  }

  private drop(one: Item): void {
    this.items.pop();
    one.n = 0;
  }

  // The length is no part of an element.
  private addLength(one: Item): void {
    one.n += this.items.length;
  }

  first(): void {
    for (const one of this.items) this.addFirst(one); // @error MT7030 "this.items"
  }

  all(): void {
    this.addAll(this.items[0]!); // @error MT7030 "this.items"
  }

  last(): void {
    this.drop(this.items[1]!); // @error MT7030 "this.items"
  }

  counted(): void {
    this.addLength(this.items[1]!);
  }
}

export function case_methods(): Item[] {
  const world = new World();
  world.first();
  world.all();
  world.last();
  world.counted();
  return world.items;
}
