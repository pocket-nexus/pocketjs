// Finds repetitions that can match one text in exponentially many ways. On a text that fails
// in the end, a backtracking machine tries all of them.
//
// The test is the one for finite automata: the characters of the repeated part are the states,
// and the repetition is ambiguous when two different paths lead from one state back to itself
// over the same text. It holds on the graph of pairs of states: such a pair of paths is a cycle
// through a pair (q, q) that also passes a pair of two different states, or an edge that exists
// twice. Assertions and references count as empty, so a repetition that only its assertions
// make unambiguous is reported as well. The result is a warning and changes no code.

import { unreachable } from "../support/assert.ts";
import { fromAdjacency, stronglyConnectedComponents } from "../support/graph.ts";
import { cannotFail } from "./direct.ts";
import { canBeEmpty, childrenOf, type Matcher, type RepeatMatcher, walk } from "./matcher.ts";
import { type CharSet, isDisjoint } from "./sets.ts";

export type Ambiguity =
  | { readonly kind: "none" }
  | { readonly kind: "exponential"; readonly node: RepeatMatcher }
  /** A repetition has too many states for the test. */
  | { readonly kind: "unknown"; readonly node: RepeatMatcher };

/** States of one repetition. The pair graph has the square of it as nodes. */
const MAX_STATES = 400;
const MAX_PAIR_EDGES = 2_000_000;

/** `maxRetries` is the limit of the target: fewer ways than that are no reason for a warning. */
export function findAmbiguity(root: Matcher, maxRetries: number): Ambiguity {
  const finder = new Finder(Math.log2(maxRetries));
  finder.visit(root, true);
  return finder.result;
}

class Finder {
  result: Ambiguity = { kind: "none" };
  /** A bounded repetition with more iterations has more ways than the limit when each has two. */
  private readonly manyIterations: number;

  constructor(manyIterations: number) {
    this.manyIterations = manyIterations;
  }

  /** Inner repetitions first, so that the result names the smallest one. `sure`: what follows cannot fail. */
  visit(node: Matcher, sure: boolean): void {
    switch (node.kind) {
      case "sequence": {
        let rest = sure;
        for (const item of node.items.toReversed()) {
          this.visit(item, rest);
          rest &&= cannotFail(item);
        }
        return;
      }
      case "look":
        // A lookaround is left at its first success.
        return this.visit(node.body, true);
      case "repeat":
        this.visit(node.body, false);
        if (this.result.kind === "exponential" || sure || node.max <= this.manyIterations) return;
        return this.test(node);
      default:
        for (const child of childrenOf(node)) this.visit(child, sure);
    }
  }

  private test(node: RepeatMatcher): void {
    // Up to the least count, each iteration can be empty or not.
    if (node.min > this.manyIterations && canBeEmpty(node.body) && readsText(node.body)) {
      this.result = { kind: "exponential", node };
      return;
    }
    const answer = new Automaton(this.manyIterations).isAmbiguous(node);
    if (answer === true) this.result = { kind: "exponential", node };
    else if (answer === undefined && this.result.kind === "none") this.result = { kind: "unknown", node };
  }
}

function readsText(node: Matcher): boolean {
  let reads = false;
  walk(node, (inner) => (reads ||= inner.kind === "set"));
  return reads;
}

/**
 * The states in which a part can start and end, each as often as there are ways to it, and the
 * number of ways through the part without a state: 0, 1, or 2 for more than one.
 */
interface Part {
  readonly first: readonly number[];
  readonly last: readonly number[];
  readonly empty: number;
}
const EMPTY_PART: Part = { first: [], last: [], empty: 1 };

class TooLarge extends Error {}

class Automaton {
  private readonly sets: CharSet[] = [];
  /** The next states, with the number of ways to take the step. */
  private readonly next: Map<number, number>[] = [];
  private readonly manyIterations: number;

  constructor(manyIterations: number) {
    this.manyIterations = manyIterations;
  }

  /** Undefined when the automaton is too large. */
  isAmbiguous(node: RepeatMatcher): boolean | undefined {
    try {
      this.loop(this.part(node.body));
      return this.hasTwoPaths();
    } catch (error) {
      if (error instanceof TooLarge) return undefined;
      throw error;
    }
  }

  private part(node: Matcher): Part {
    switch (node.kind) {
      case "set": {
        if (this.sets.length >= MAX_STATES) throw new TooLarge();
        const state = this.sets.push(node.set) - 1;
        this.next.push(new Map());
        return { first: [state], last: [state], empty: 0 };
      }
      case "sequence":
        return node.items.reduce((part, item) => this.join(part, this.part(item)), EMPTY_PART);
      case "choice": {
        const arms = node.arms.map((arm) => this.part(arm));
        return { first: arms.flatMap((arm) => arm.first), last: arms.flatMap((arm) => arm.last), empty: Math.min(2, arms.reduce((ways, arm) => ways + arm.empty, 0)) };
      }
      case "group":
        return this.part(node.body);
      case "repeat": {
        // Above the least count an empty iteration fails, and the only way on is to stop.
        if (node.max > this.manyIterations && node.min !== node.max) {
          const body = this.part(node.body);
          this.loop(body);
          return { ...body, empty: node.min === 0 ? 1 : body.empty };
        }
        let part = EMPTY_PART;
        for (let count = node.max - 1; count >= 0; count--) {
          const body = this.part(node.body);
          part = count < node.min ? this.join(body, part) : { ...this.join({ ...body, empty: 0 }, part), empty: 1 };
        }
        return part;
      }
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

  private loop(part: Part): void {
    this.link(part.last, part.first);
  }

  private join(a: Part, b: Part): Part {
    this.link(a.last, b.first);
    const times = (states: readonly number[], ways: number): readonly number[] => (ways === 0 ? [] : ways === 1 ? states : [...states, ...states]);
    return { first: [...a.first, ...times(b.first, a.empty)], last: [...times(a.last, b.empty), ...b.last], empty: Math.min(2, a.empty * b.empty) };
  }

  private link(from: readonly number[], to: readonly number[]): void {
    for (const state of from) for (const next of to) this.next[state]?.set(next, (this.next[state]?.get(next) ?? 0) + 1);
  }

  private hasTwoPaths(): boolean {
    const size = this.sets.length;
    const pairs: number[][] = Array.from({ length: size * size }, () => []);
    const doubled: (readonly [from: number, to: number])[] = [];
    let edges = 0;
    for (let a = 0; a < size; a++) {
      for (let b = a; b < size; b++) {
        for (const [nextA, ways] of this.next[a] ?? []) {
          for (const nextB of this.next[b]?.keys() ?? []) {
            if (isDisjoint(this.sets[nextA] ?? [], this.sets[nextB] ?? [])) continue;
            if (++edges > MAX_PAIR_EDGES) throw new TooLarge();
            const to = Math.min(nextA, nextB) * size + Math.max(nextA, nextB);
            pairs[a * size + b]?.push(to);
            if (a === b && nextA === nextB && ways > 1) doubled.push([a * size + b, to]);
          }
        }
      }
    }
    const isSame = (pair: number): boolean => Math.floor(pair / size) === pair % size;
    const component = new Map<number, number>();
    const components = stronglyConnectedComponents(fromAdjacency(pairs));
    for (const [index, { nodes, cyclic }] of components.entries()) {
      if (!cyclic) continue;
      if (nodes.some(isSame) && !nodes.every(isSame)) return true;
      for (const pair of nodes) component.set(pair, index);
    }
    return doubled.some(([from, to]) => component.has(from) && component.get(from) === component.get(to));
  }
}
