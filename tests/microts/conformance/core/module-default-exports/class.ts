// The default export is a class.
import type { i32 } from "@pocketjs/framework/solid/std";

export const capacity: i32 = 8;

export default class Stack {
  private items: i32[] = [];

  push(item: i32): void {
    this.items.push(item);
  }

  sum(): i32 {
    return this.items.reduce((a, b) => a + b, 0);
  }
}
