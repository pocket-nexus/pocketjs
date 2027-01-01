import { assert } from "./assert.ts";
import { BitSet } from "./bitset.ts";

/**
 * A directed graph over the nodes `0 .. size-1`. `N` may be a branded id, so a table and
 * an edge function form a graph without conversion. Results depend only on the node
 * numbering and the order of `successors`. Traversals keep their own stack: depth is
 * bounded by memory, not by the JavaScript call stack.
 */
export interface Graph<N extends number> {
  readonly size: number;
  successors(node: N): Iterable<N>;
}

export function fromAdjacency<N extends number>(lists: readonly (readonly N[])[]): Graph<N> {
  return {
    size: lists.length,
    successors(node) {
      const list = lists[node];
      assert(list !== undefined, `node ${node} is outside the graph`);
      return list;
    },
  };
}

/** The same nodes with every edge turned around. Predecessors are in ascending order. */
export function reverse<N extends number>(graph: Graph<N>): Graph<N> {
  const lists = Array.from({ length: graph.size }, (): N[] => []);
  for (const node of nodesOf(graph)) {
    for (const next of graph.successors(node)) {
      const list = lists[next];
      assert(list !== undefined, `edge ${node} -> ${next} leaves the graph`);
      list.push(node);
    }
  }
  return fromAdjacency(lists);
}

export interface Component<N extends number> {
  /** In ascending order. */
  readonly nodes: readonly N[];
  /** More than one node, or one node with an edge to itself. */
  readonly cyclic: boolean;
}

/**
 * Strongly connected components in reverse topological order: a component comes after
 * every component it has an edge to. On a call graph, callees come first.
 */
export function stronglyConnectedComponents<N extends number>(graph: Graph<N>): Component<N>[] {
  const UNVISITED = -1;
  const order = new Int32Array(graph.size).fill(UNVISITED);
  const low = new Int32Array(graph.size);
  const onStack = new BitSet<N>(graph.size);
  const selfLoop = new BitSet<N>(graph.size);
  const stack: N[] = [];
  const components: Component<N>[] = [];
  let counter = 0;

  const enter = (node: N): Frame<N> => {
    order[node] = low[node] = counter++;
    stack.push(node);
    onStack.set(node);
    return { node, edges: graph.successors(node)[Symbol.iterator]() };
  };
  const relax = (node: N, value: number): void => {
    low[node] = Math.min(at(low, node), value);
  };

  for (const root of nodesOf(graph)) {
    if (at(order, root) !== UNVISITED) continue;
    const frames = [enter(root)];
    for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
      const { node } = frame;
      const edge = frame.edges.next();
      if (edge.done !== true) {
        const next = edge.value;
        if (next === node) selfLoop.set(node);
        if (at(order, next) === UNVISITED) frames.push(enter(next));
        else if (onStack.has(next)) relax(node, at(order, next));
        continue;
      }
      frames.pop();
      const parent = frames.at(-1);
      if (parent !== undefined) relax(parent.node, at(low, node));
      if (at(low, node) !== at(order, node)) continue;
      // `node` is the root of a component: its members are the stack from `node` up.
      const nodes = stack.splice(stack.lastIndexOf(node));
      for (const member of nodes) onStack.clear(member);
      nodes.sort((a, b) => a - b);
      components.push({ nodes, cyclic: nodes.length > 1 || selfLoop.has(node) });
    }
  }
  return components;
}

export type TopologicalResult<N extends number> =
  | { readonly kind: "ok"; readonly order: readonly N[] }
  /** Each node has an edge to the following one, the last has an edge to the first. */
  | { readonly kind: "cycle"; readonly cycle: readonly N[] };

/**
 * Orders nodes so that every edge goes forwards (`a -> b` puts a before b). Without
 * edges the order is the numbering.
 */
export function topologicalSort<N extends number>(graph: Graph<N>): TopologicalResult<N> {
  const active = new BitSet<N>(graph.size);
  const done = new BitSet<N>(graph.size);
  const postorder: N[] = [];
  const enter = (node: N): Frame<N> => {
    active.set(node);
    // Later siblings are finished first, so the reversed postorder keeps edge order.
    return { node, edges: [...graph.successors(node)].reverse()[Symbol.iterator]() };
  };

  for (const root of [...nodesOf(graph)].reverse()) {
    if (done.has(root)) continue;
    const frames = [enter(root)];
    for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
      const edge = frame.edges.next();
      if (edge.done === true) {
        frames.pop();
        active.clear(frame.node);
        done.set(frame.node);
        postorder.push(frame.node);
        continue;
      }
      const next = edge.value;
      if (active.has(next)) {
        const path = frames.map((f) => f.node);
        return { kind: "cycle", cycle: path.slice(path.indexOf(next)) };
      }
      if (!done.has(next)) frames.push(enter(next));
    }
  }
  return { kind: "ok", order: postorder.reverse() };
}

/** Nodes reachable from the roots, the roots included. */
export function reachable<N extends number>(graph: Graph<N>, roots: Iterable<N>): BitSet<N> {
  const seen = new BitSet<N>(graph.size);
  const pending: N[] = [];
  const visit = (node: N): void => {
    if (seen.set(node)) pending.push(node);
  };
  for (const root of roots) visit(root);
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    for (const next of graph.successors(node)) visit(next);
  }
  return seen;
}

/**
 * Runs `step` on every seed and on every node passed to `enqueue`, first in first out,
 * until nothing is queued. A node that is already waiting is not queued twice; a node
 * may be queued again while or after it runs. Termination is the caller's obligation:
 * a step enqueues only when a value of finite height has grown.
 */
export function runWorklist<N extends number>(
  size: number,
  seeds: Iterable<N>,
  step: (node: N, enqueue: (node: N) => void) => void,
): void {
  const waiting = new BitSet<N>(size);
  let current: N[] = [];
  let next: N[] = [];
  const enqueue = (node: N): void => {
    if (waiting.set(node)) next.push(node);
  };
  for (const seed of seeds) enqueue(seed);
  while (next.length > 0) {
    [current, next] = [next, []];
    for (const node of current) {
      waiting.clear(node);
      step(node, enqueue);
    }
  }
}

/**
 * Solves a monotone dataflow problem. `transfer` recomputes the value of a node and
 * returns whether it changed; a change re-runs the node's successors. Every node runs
 * at least once. For a problem where a node depends on its callees, pass `reverse` of
 * the call graph.
 */
export function fixpoint<N extends number>(graph: Graph<N>, transfer: (node: N) => boolean): void {
  runWorklist<N>(graph.size, nodesOf(graph), (node, enqueue) => {
    if (!transfer(node)) return;
    for (const next of graph.successors(node)) enqueue(next);
  });
}

interface Frame<N extends number> {
  readonly node: N;
  readonly edges: Iterator<N>;
}

function* nodesOf<N extends number>(graph: Graph<N>): IterableIterator<N> {
  // The nodes of a graph are 0 .. size-1 by definition, so each number is an N.
  for (let i = 0; i < graph.size; i++) yield i as N;
}

function at(table: Int32Array, node: number): number {
  const value = table[node];
  assert(value !== undefined, `node ${node} is outside the graph`);
  return value;
}
