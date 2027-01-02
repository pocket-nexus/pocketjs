// Finds repetitions that can match one text in so many ways that a backtracking machine, which
// tries all of them on a text that fails in the end, passes the limit of retries.
//
// The first test is the one for finite automata: the repeated part is ambiguous when two
// different paths lead from one of its states back to itself over the same text. Without such a
// pair of paths the number of ways does not grow with the iterations. With one, a repetition
// without a bound has exponentially many ways. A bounded one has as many as its count, the ways
// of its body and the repetitions around it make together: they are counted on a text that
// repeats the one of the two paths.
//
// Assertions and references count as empty, so a repetition that only its assertions make
// unambiguous is reported as well. The result is a warning and changes no code.

import { Automaton, Budget, OutOfBudget, type Ways } from "./automaton.ts";
import { cannotFail, type DirectPlan } from "./direct.ts";
import { canBeEmpty, childrenOf, type Matcher, type RepeatMatcher, walk } from "./matcher.ts";
import { PairGraph, type Pump } from "./pair-graph.ts";

export type Ambiguity =
  | { readonly kind: "none" }
  /** More ways to match one text than the limit of retries. */
  | { readonly kind: "exponential"; readonly node: RepeatMatcher }
  /** The test of the pattern spent `MAX_WORK` at this repetition. */
  | { readonly kind: "unknown"; readonly node: RepeatMatcher };

/** The units that the test of one pattern can spend: see `Budget`. */
const MAX_WORK = 3_000_000;
/** The length of the text on which the ways of a bounded repetition are counted. */
const TEXT_LENGTH = 128;

/** `plan` is the direct plan of `root`, when it has one; then a table keeps its decisions as well. */
export function findAmbiguity(root: Matcher, maxRetries: number, plan?: DirectPlan): Ambiguity {
  // With a plan no iteration keeps a second way: whatever ways exist, one is tried.
  if (plan !== undefined) return { kind: "none" };
  const finder = new Finder(maxRetries);
  finder.visit(root, true, undefined);
  return finder.result;
}

class Finder {
  result: Ambiguity = { kind: "none" };
  private readonly budget = new Budget(MAX_WORK);
  private readonly maxRetries: number;

  constructor(maxRetries: number) {
    this.maxRetries = maxRetries;
  }

  /**
   * Inner repetitions first, so that the result names the smallest one. `sure`: what follows
   * cannot fail. `around`: the outermost repetition whose iterations a failure here tries again.
   */
  visit(node: Matcher, sure: boolean, around: RepeatMatcher | undefined): void {
    switch (node.kind) {
      case "sequence": {
        let rest = sure;
        for (const item of node.items.toReversed()) {
          this.visit(item, rest, around);
          rest &&= cannotFail(item);
        }
        return;
      }
      case "look":
        // A lookaround is left at its first success.
        return this.visit(node.body, true, undefined);
      case "repeat":
        this.visit(node.body, false, sure ? undefined : (around ?? node));
        if (this.result.kind !== "none" || sure || node.max === 1) return;
        return this.test(node, around ?? node);
      default:
        for (const child of childrenOf(node)) this.visit(child, sure, around);
    }
  }

  private test(node: RepeatMatcher, context: RepeatMatcher): void {
    try {
      if (this.hasTooManyWays(node, context)) this.result = { kind: "exponential", node };
    } catch (error) {
      if (!(error instanceof OutOfBudget)) throw error;
      this.result = { kind: "unknown", node };
    }
  }

  private hasTooManyWays(node: RepeatMatcher, context: RepeatMatcher): boolean {
    const { budget } = this;
    const graph = new PairGraph(new Automaton(node.body, true, TEXT_LENGTH, budget), budget);
    let pumps = graph.ambiguousPumps();
    if (pumps.length > 0 && node.max === Infinity) return true;
    if (pumps.length === 0) {
      // Up to the least count, each iteration can be empty or not.
      if (node.min <= 1 || !canBeEmpty(node.body) || !readsText(node.body)) return false;
      pumps = graph.pumps();
    }
    const automaton = new Automaton(context, false, TEXT_LENGTH, budget);
    return pumps.some((pump) => countWays(automaton, pump, this.maxRetries) > this.maxRetries);
  }
}

function readsText(node: Matcher): boolean {
  let reads = false;
  walk(node, (inner) => (reads ||= inner.kind === "set"));
  return reads;
}

/**
 * The retries of a search that fails on a text which leads to the start of the pump and then
 * repeats it: one for each way to match each start of the text. Stops above `limit`.
 */
function countWays(automaton: Automaton, { from, chars }: Pump, limit: number): number {
  let ways: Ways | undefined;
  let total = 0;
  const read = (char: number): void => {
    ways = automaton.reading(ways === undefined ? automaton.start : automaton.after(ways), char);
    for (const count of ways.values()) total += count;
  };
  for (const char of textTo(automaton, from)) read(char);
  for (let length = 0; length < TEXT_LENGTH && total <= limit && ways?.size !== 0; length++) read(chars[length % chars.length] ?? 0);
  return total;
}

/** A shortest text whose last character is read by a copy of `goal`. */
function textTo(automaton: Automaton, goal: Matcher): readonly number[] {
  const before = new Map<number, number | undefined>();
  const seen = new Set<Ways>();
  const queue: number[] = [];
  const enter = (to: Ways, from: number | undefined): void => {
    if (seen.has(to)) return;
    seen.add(to);
    for (const state of to.keys()) {
      if (before.has(state)) continue;
      before.set(state, from);
      queue.push(state);
    }
  };
  enter(automaton.start, undefined);
  for (const state of queue) {
    if (automaton.states[state] !== goal) {
      for (const { to } of automaton.next[state] ?? []) enter(to, state);
      continue;
    }
    const text: number[] = [];
    for (let at: number | undefined = state; at !== undefined; at = before.get(at)) text.push(automaton.states[at]?.set[0] ?? 0);
    return text.reverse();
  }
  return [];
}
