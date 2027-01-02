// The pairs of states that an automaton can be in after the same text, when both start in one
// state. Two different paths from a state back to itself over one text are a cycle through a
// pair of equal states that also passes a pair of different ones, or a step that exists twice.

import { fromAdjacency, stronglyConnectedComponents } from "../support/graph.ts";
import type { Automaton, Budget, Step, Ways } from "./automaton.ts";
import type { SetMatcher } from "./matcher.ts";
import { type CharSet, intersect } from "./sets.ts";

/** A text that leads from a state that reads `from` back to it. */
export interface Pump {
  readonly from: SetMatcher;
  readonly chars: readonly number[];
}

/** Each pump starts at another part of the pattern. */
const MAX_PUMPS = 16;

interface Node {
  /** A character that leads to the pair; undefined for a joint. */
  readonly char: number | undefined;
  /** The state, when both are the same. */
  readonly same: number | undefined;
}

/**
 * All steps between two shared sets of states meet in one node, a joint, so that the
 * alternatives of a repeated choice do not need an edge for each pair of them.
 */
export class PairGraph {
  private readonly automaton: Automaton;
  private readonly budget: Budget;
  private readonly nodes: Node[] = [];
  private readonly edges: number[][] = [];
  private readonly pairs = new Map<number, number>();
  private readonly joints = new Map<Ways, Map<Ways, number>>();
  private readonly common = new Map<CharSet, Map<CharSet, number | undefined>>();
  private readonly component: readonly number[];
  /** The components with a cycle. */
  private readonly cyclic = new Set<number>();
  /** The components with a cycle through a pair of different states. */
  private readonly split = new Set<number>();

  constructor(automaton: Automaton, budget: Budget) {
    this.automaton = automaton;
    this.budget = budget;
    const work: (readonly [a: number, b: number, node: number])[] = [];
    automaton.states.forEach(({ set }, state) => this.pair(state, state, set[0] ?? 0, work));
    for (let item = work.pop(); item !== undefined; item = work.pop()) {
      const [a, b, node] = item;
      for (const one of automaton.next[a] ?? []) for (const two of automaton.next[b] ?? []) this.edges[node]?.push(this.joint(one.to, two.to, work));
    }
    const component: number[] = [];
    for (const [index, { nodes, cyclic }] of stronglyConnectedComponents(fromAdjacency(this.edges)).entries()) {
      for (const node of nodes) component[node] = index;
      if (!cyclic) continue;
      this.cyclic.add(index);
      if (nodes.some((node) => this.isSplit(node))) this.split.add(index);
    }
    this.component = component;
  }

  /** Pumps with two different paths for their text. */
  ambiguousPumps(): readonly Pump[] {
    return this.collect((state, node) => {
      const component = this.component[node];
      if (component === undefined || !this.cyclic.has(component)) return undefined;
      for (const target of this.doubled(state)) {
        const next = this.pairs.get(this.key(target, target));
        if (next === undefined || this.component[next] !== component) continue;
        return [next, ...(next === node ? [] : this.path(next, (to) => to === node))];
      }
      if (!this.split.has(component)) return undefined;
      const out = this.path(node, (to) => this.isSplit(to));
      const middle = out.at(-1);
      return middle === undefined ? undefined : [...out, ...this.path(middle, (to) => to === node)];
    });
  }

  /** Pumps with at least one path. */
  pumps(): readonly Pump[] {
    return this.collect((_, node) => {
      const component = this.component[node];
      return component === undefined || !this.cyclic.has(component) ? undefined : this.path(node, (to) => to === node);
    });
  }

  private collect(cycle: (state: number, node: number) => readonly number[] | undefined): readonly Pump[] {
    const found = new Map<SetMatcher, Pump>();
    for (const [state, from] of this.automaton.states.entries()) {
      const node = this.pairs.get(this.key(state, state));
      if (node === undefined || found.has(from)) continue;
      const nodes = cycle(state, node);
      if (nodes === undefined) continue;
      found.set(from, { from, chars: nodes.flatMap((at) => this.nodes[at]?.char ?? []) });
      if (found.size === MAX_PUMPS) break;
    }
    return [...found.values()];
  }

  /** The states to which more than one step leads from this one. */
  private doubled(state: number): readonly number[] {
    const steps: readonly Step[] = this.automaton.next[state] ?? [];
    return [...this.automaton.advance(steps)].flatMap(([to, ways]) => (ways > 1 ? [to] : []));
  }

  private isSplit(node: number): boolean {
    const entry = this.nodes[node];
    return entry !== undefined && entry.char !== undefined && entry.same === undefined;
  }

  private key(a: number, b: number): number {
    return Math.min(a, b) * this.automaton.states.length + Math.max(a, b);
  }

  private node(node: Node): number {
    this.edges.push([]);
    return this.nodes.push(node) - 1;
  }

  private pair(a: number, b: number, char: number, work: (readonly [a: number, b: number, node: number])[]): number {
    const key = this.key(a, b);
    const known = this.pairs.get(key);
    if (known !== undefined) return known;
    const node = this.node({ char, same: a === b ? a : undefined });
    this.pairs.set(key, node);
    work.push([a, b, node]);
    return node;
  }

  private joint(one: Ways, two: Ways, work: (readonly [a: number, b: number, node: number])[]): number {
    this.budget.spend(1);
    const known = this.joints.get(one)?.get(two) ?? this.joints.get(two)?.get(one);
    if (known !== undefined) return known;
    const joint = this.node({ char: undefined, same: undefined });
    const row = this.joints.get(one) ?? new Map<Ways, number>();
    this.joints.set(one, row.set(two, joint));
    this.budget.spend(one.size * two.size);
    for (const a of one.keys()) {
      for (const b of two.keys()) {
        const char = this.commonChar(this.automaton.states[a]?.set ?? [], this.automaton.states[b]?.set ?? []);
        if (char !== undefined) this.edges[joint]?.push(this.pair(a, b, char, work));
      }
    }
    return joint;
  }

  private commonChar(a: CharSet, b: CharSet): number | undefined {
    if (a === b) return a[0];
    const row = this.common.get(a) ?? new Map<CharSet, number | undefined>();
    if (row.has(b)) return row.get(b);
    this.budget.spend((a.length + b.length) / 4);
    const char = intersect(a, b)[0];
    this.common.set(a, row.set(b, char));
    return char;
  }

  /** The nodes of a shortest path from `start` to a node of the same component that is a goal, without `start`. */
  private path(start: number, isGoal: (node: number) => boolean): readonly number[] {
    const before = new Map<number, number>();
    const queue = [start];
    for (const node of queue) {
      this.budget.spend(1);
      for (const next of this.edges[node] ?? []) {
        if (before.has(next) || this.component[next] !== this.component[start]) continue;
        before.set(next, node);
        if (!isGoal(next)) {
          queue.push(next);
          continue;
        }
        const nodes: number[] = [next];
        for (let at = node; at !== start; at = before.get(at) ?? start) nodes.push(at);
        return nodes.reverse();
      }
    }
    return [];
  }
}
