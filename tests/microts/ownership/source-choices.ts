// The choices of a generator of source programs: the same for a seed on every machine.

export class Choices {
  private state: number;

  constructor(seed: number) {
    this.state = Math.imul(seed, 2654435761) >>> 0 || 1;
    // The first numbers of near seeds are near each other.
    for (let i = 0; i < 6; i++) this.next();
  }

  /** xorshift32 */
  private next(): number {
    let x = this.state;
    x = (x ^ (x << 13)) >>> 0;
    x ^= x >>> 17;
    x = (x ^ (x << 5)) >>> 0;
    return (this.state = x);
  }

  below(count: number): number {
    return this.next() % count;
  }

  /** True in `percent` of 100 cases. */
  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  pick<T>(items: readonly [T, ...T[]] | readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new Error("a choice among nothing");
    return item;
  }
}

/** The import of the programs. */
export const STD = 'import type { i32 } from "@pocketjs/framework/solid/std";\n';
