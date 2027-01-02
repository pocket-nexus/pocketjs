import { describe, expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import {
  fixpoint,
  fromAdjacency,
  type Graph,
  reachable,
  reverse,
  runWorklist,
  stronglyConnectedComponents,
  topologicalSort,
} from "../../../microts/compiler/support/graph.ts";
import { random } from "./random.ts";

const empty = fromAdjacency<number>([]);
/** 0 -> 1 -> 2 -> ... -> n-1, long enough to overflow a recursive traversal. */
const chain = (n: number): Graph<number> => ({ size: n, successors: (i) => (i + 1 < n ? [i + 1] : []) });
const nodes = (g: Graph<number>) => stronglyConnectedComponents(g).map((c) => c.nodes);

describe("stronglyConnectedComponents", () => {
  test("acyclic graph: successors come first", () => {
    expect(nodes(empty)).toEqual([]);
    expect(nodes(fromAdjacency<number>([[1, 2], [3], [3], []]))).toEqual([[3], [1], [2], [0]]);
  });

  test("cycles, self edges and cross edges", () => {
    const g = fromAdjacency<number>([[1], [2, 3], [0], [4], [3, 5], [5], []]);
    expect(stronglyConnectedComponents(g)).toEqual([
      { nodes: [5], cyclic: true },
      { nodes: [3, 4], cyclic: true },
      { nodes: [0, 1, 2], cyclic: true },
      { nodes: [6], cyclic: false },
    ]);
  });

  test("an edge into a finished component does not merge it", () => {
    expect(nodes(fromAdjacency<number>([[1], [], [1, 0]]))).toEqual([[1], [0], [2]]);
  });

  test("deep graphs", () => {
    const n = 50_000;
    expect(nodes(chain(n))).toHaveLength(n);
    const ring: Graph<number> = { size: n, successors: (i) => [(i + 1) % n] };
    expect(stronglyConnectedComponents(ring).map((c) => c.nodes.length)).toEqual([n]);
  });

  test("an edge that leaves the graph is a bug", () => {
    expect(() => nodes(fromAdjacency<number>([[1]]))).toThrow(CompilerBug);
  });
});

describe("topologicalSort", () => {
  test("keeps the numbering without edges and puts sources before targets", () => {
    expect(topologicalSort(empty)).toEqual({ kind: "ok", order: [] });
    expect(topologicalSort(fromAdjacency<number>([[], [], []]))).toEqual({ kind: "ok", order: [0, 1, 2] });
    expect(topologicalSort(fromAdjacency<number>([[], [0], [1, 0], [2]]))).toEqual({ kind: "ok", order: [3, 2, 1, 0] });
    expect(topologicalSort(fromAdjacency<number>([[1, 2], [3], [3], []]))).toEqual({ kind: "ok", order: [0, 1, 2, 3] });
    const deep = topologicalSort(chain(50_000));
    expect(deep.kind === "ok" && deep.order.length).toBe(50_000);
  });

  test("reports the nodes of a cycle without the path that leads to it", () => {
    expect(topologicalSort(fromAdjacency<number>([[0]]))).toEqual({ kind: "cycle", cycle: [0] });
    const edges = [[1], [2], [3], [1]];
    const result = topologicalSort(fromAdjacency(edges));
    if (result.kind !== "cycle") throw new Error("expected a cycle");
    expect([...result.cycle].sort()).toEqual([1, 2, 3]);
    result.cycle.forEach((node, i) => {
      expect(edges[node]).toContain(result.cycle[(i + 1) % result.cycle.length] as number);
    });
  });
});

test("reachable includes the roots and ends on cycles", () => {
  const g = fromAdjacency<number>([[1], [0], [3], []]);
  expect([...reachable(g, [])]).toEqual([]);
  expect([...reachable(g, [1])]).toEqual([0, 1]);
  expect([...reachable(g, [2, 0])]).toEqual([0, 1, 2, 3]);
  expect(() => reachable(g, [4])).toThrow(CompilerBug);
});

test("reverse turns edges around", () => {
  const r = reverse(fromAdjacency<number>([[1, 2], [2], []]));
  expect([0, 1, 2].map((n) => [...r.successors(n)])).toEqual([[], [0], [0, 1]]);
});

test("runWorklist is first in first out and queues a waiting node once", () => {
  const seen: number[] = [];
  runWorklist<number>(4, [2, 0, 2], (node, enqueue) => {
    seen.push(node);
    if (seen.length > 3) return;
    enqueue(0);
    enqueue(3);
    if (node === 2) enqueue(2);
  });
  expect(seen).toEqual([2, 0, 3, 2, 0, 3]);
});

test("fixpoint propagates through a cycle", () => {
  // Which nodes can reach node 3, computed by pushing facts against the edges.
  const calls = fromAdjacency<number>([[1], [2, 0], [3], [], [4]]);
  const reaches = [false, false, false, true, false];
  fixpoint(reverse(calls), (node) => {
    const next = reaches[node] === true || [...calls.successors(node)].some((s) => reaches[s]);
    const changed = next !== reaches[node] || node === 3;
    reaches[node] = next;
    return changed;
  });
  expect(reaches).toEqual([true, true, true, true, false]);
});

test("agrees with transitive closure on pseudo-random graphs", () => {
  const next = random(11);
  for (let round = 0; round < 300; round++) {
    const size = 1 + next(9);
    const lists = Array.from({ length: size }, () => Array.from({ length: next(3) }, () => next(size)));
    const g = fromAdjacency<number>(lists);
    const all = lists.map((_, n) => n);
    /** Nodes reachable over at least one edge. */
    const closure = all.map((n) => reachable(g, g.successors(n)));
    const reaches = (a: number, b: number): boolean => closure[a]?.has(b) === true;

    const components = stronglyConnectedComponents(g);
    expect(components.flatMap((c) => c.nodes).sort((a, b) => a - b)).toEqual(all);
    const rank = new Map(components.flatMap((c, i) => c.nodes.map((n) => [n, i] as const)));
    for (const a of all) {
      expect(components[rank.get(a) ?? -1]?.cyclic).toBe(reaches(a, a));
      for (const b of all) {
        if (a !== b) expect(rank.get(a) === rank.get(b)).toBe(reaches(a, b) && reaches(b, a));
        if (reaches(a, b)) expect(rank.get(b) ?? -1).toBeLessThanOrEqual(rank.get(a) ?? -1);
      }
    }

    const sorted = topologicalSort(g);
    expect(sorted.kind).toBe(components.some((c) => c.cyclic) ? "cycle" : "ok");
    if (sorted.kind === "ok") {
      lists.forEach((targets, a) => {
        for (const b of targets) expect(sorted.order.indexOf(a)).toBeLessThan(sorted.order.indexOf(b));
      });
    } else {
      sorted.cycle.forEach((a, i) => expect(lists[a]).toContain(sorted.cycle[(i + 1) % sorted.cycle.length] ?? -1));
    }
  }
});
