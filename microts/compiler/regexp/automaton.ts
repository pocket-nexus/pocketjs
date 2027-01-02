// The automaton of a part of a pattern: one state per character that the part can read, with the
// number of ways to go from one to the next. A bounded repetition has one copy of its body per
// iteration. Assertions and references count as empty.

import { unreachable } from "../support/assert.ts";
import type { Matcher, RepeatMatcher, SetMatcher } from "./matcher.ts";
import { has } from "./sets.ts";

/** What a test of a pattern may cost: every state, edge and pair it looks at is counted. */
export class Budget {
  private left: number;

  constructor(units: number) {
    this.left = units;
  }

  spend(units: number): void {
    this.left -= units;
    if (this.left < 0) throw new OutOfBudget();
  }
}

export class OutOfBudget extends Error {}

/** States, each with the number of ways to it. */
export type Ways = ReadonlyMap<number, number>;

/** Steps from one state to all of `to`, each in `ways` ways times its own. States share the map. */
export interface Step {
  readonly to: Ways;
  readonly ways: number;
}

interface Part {
  readonly first: Ways;
  readonly last: Ways;
  /** The ways through the part that read nothing. */
  readonly empty: number;
}

const NO_WAYS: Ways = new Map();
const EMPTY_PART: Part = { first: NO_WAYS, last: NO_WAYS, empty: 1 };
/** Ways above this number are not told apart. */
const MANY = 1e12;
/** What one node of a body costs for each of its copies. */
const NODE_COST = 20;

export class Automaton {
  /** The part of the pattern that each state is a copy of. */
  readonly states: SetMatcher[] = [];
  readonly next: Step[][] = [];
  readonly start: Ways;
  private readonly budget: Budget;
  private readonly copies: number;

  /**
   * `looped`: the part is followed by itself. Of a repetition without a bound, or with a larger
   * one than `copies`, the iterations above the least count are a loop.
   */
  constructor(node: Matcher, looped: boolean, copies: number, budget: Budget) {
    this.copies = copies;
    this.budget = budget;
    const part = this.part(node);
    if (looped) this.link(part.last, part.first);
    this.start = part.first;
  }

  private part(node: Matcher): Part {
    this.budget.spend(NODE_COST);
    switch (node.kind) {
      case "set": {
        if (node.set.length === 0) return { first: NO_WAYS, last: NO_WAYS, empty: 0 };
        const only: Ways = new Map([[this.states.push(node) - 1, 1]]);
        this.next.push([]);
        return { first: only, last: only, empty: 0 };
      }
      case "sequence":
        return node.items.reduce((part, item) => this.join(part, this.part(item)), EMPTY_PART);
      case "choice": {
        const arms = node.arms.map((arm) => this.part(arm));
        return {
          first: this.merge(arms.map((arm): Step => ({ to: arm.first, ways: 1 }))),
          last: this.merge(arms.map((arm): Step => ({ to: arm.last, ways: 1 }))),
          empty: limited(arms.reduce((ways, arm) => ways + arm.empty, 0)),
        };
      }
      case "group":
        return this.part(node.body);
      case "repeat":
        return this.repeat(node);
      case "look":
      case "textStart":
      case "lineStart":
      case "textEnd":
      case "lineEnd":
      case "wordBoundary":
      case "reference":
      case "hole":
        return EMPTY_PART;
      default:
        return unreachable(node, "matcher");
    }
  }

  /** Above the least count an empty iteration fails, and the only way on is to stop. */
  private repeat({ body, min, max }: RepeatMatcher): Part {
    let part = EMPTY_PART;
    let count = max;
    if (max !== min && max > this.copies) {
      const again = this.part(body);
      this.link(again.last, again.first);
      part = { ...again, empty: 1 };
      count = min;
    }
    while (--count >= 0) {
      const states = this.states.length;
      const copy = this.part(body);
      part = count < min ? this.join(copy, part) : { ...this.join({ ...copy, empty: 0 }, part), empty: 1 };
      // Copies of a part that reads nothing are all the same.
      if (this.states.length === states && copy.empty === 1) break;
    }
    return part;
  }

  private join(a: Part, b: Part): Part {
    this.link(a.last, b.first);
    return {
      first: this.merge([{ to: a.first, ways: 1 }, { to: b.first, ways: a.empty }]),
      last: this.merge([{ to: a.last, ways: b.empty }, { to: b.last, ways: 1 }]),
      empty: limited(a.empty * b.empty),
    };
  }

  private link(from: Ways, to: Ways): void {
    if (to.size === 0) return;
    this.budget.spend(from.size);
    for (const [state, ways] of from) this.next[state]?.push({ to, ways });
  }

  private merge(steps: readonly Step[]): Ways {
    const used = steps.filter(({ to, ways }) => to.size > 0 && ways > 0);
    const [only] = used;
    if (only === undefined) return NO_WAYS;
    if (used.length === 1 && only.ways === 1) return only.to;
    return this.advance(used);
  }

  /** The states after all of `steps`. */
  advance(steps: readonly Step[]): Ways {
    const result = new Map<number, number>();
    for (const { to, ways } of steps) {
      this.budget.spend(to.size);
      for (const [state, more] of to) result.set(state, limited((result.get(state) ?? 0) + ways * more));
    }
    return result;
  }

  /** Those of `ways` whose state reads the character. */
  reading(ways: Ways, char: number): Ways {
    this.budget.spend(ways.size);
    return new Map([...ways].filter(([state]) => has(this.states[state]?.set ?? [], char)));
  }

  /** The states that can follow `from`, before the next character is known. */
  after(from: Ways): Ways {
    const counts = new Map<Ways, number>();
    for (const [state, count] of from) for (const { to, ways } of this.next[state] ?? []) counts.set(to, limited((counts.get(to) ?? 0) + count * ways));
    this.budget.spend(from.size);
    return this.advance([...counts].map(([to, ways]): Step => ({ to, ways })));
  }
}

function limited(ways: number): number {
  return Math.min(ways, MANY);
}
