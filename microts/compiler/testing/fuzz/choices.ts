// The source of every decision of a generator. Two generators with one seed make the same
// decisions.

import { bug } from "../../support/assert.ts";

export class Choices {
  private state: number;

  constructor(seed: number) {
    this.state = seed | 0;
  }

  /** An integer from 0 to below `n` (mulberry32). */
  below(n: number): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  }

  between(first: number, last: number): number {
    return first + this.below(last - first + 1);
  }

  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) bug("a choice among nothing");
    return items[this.below(items.length)] as T;
  }

  /** An entry of a weight table. An entry with the weight zero is never chosen. */
  weighted<K>(entries: readonly (readonly [item: K, weight: number])[]): K {
    let left = this.below(entries.reduce((sum, [, weight]) => sum + weight, 0));
    for (const [item, weight] of entries) {
      if (left < weight) return item;
      left -= weight;
    }
    return bug("the weights of a choice are all zero");
  }

  /** A subset in the order of `items`. */
  some<T>(items: readonly T[], percent: number): T[] {
    return items.filter(() => this.chance(percent));
  }
}
