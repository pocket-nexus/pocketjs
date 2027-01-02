// Which variables and temporaries of a function are used after each operation. The states
// of the analysis drop what they know about the others.

import { bug, unreachable } from "../support/assert.ts";
import { reverse, fromAdjacency, runWorklist } from "../support/graph.ts";
import type { LocalId } from "../support/ids.ts";
import type { Body, IndexExpr, Op, Ref } from "./alias-ops.ts";

export type LiveSet = ReadonlySet<LocalId>;

export interface Liveness {
  /** What is live when the block starts. */
  atStart(block: number): LiveSet;
  after(block: number, op: number): LiveSet;
}

export function liveness(body: Body): Liveness {
  const size = body.blocks.length;
  const graph = fromAdjacency(body.blocks.map(({ successors }) => successors));
  const starts: LiveSet[] = Array.from({ length: size }, () => new Set<LocalId>());
  const ends: LiveSet[] = Array.from({ length: size }, () => new Set<LocalId>());
  const before = reverse(graph);
  runWorklist(size, Array.from({ length: size }, (_, i) => size - 1 - i), (block, enqueue) => {
    const { ops, successors } = body.blocks[block] ?? bug("a block is missing");
    const end = new Set<LocalId>();
    for (const next of successors) for (const local of starts[next] ?? []) end.add(local);
    ends[block] = end;
    const start = ops.reduceRight<LiveSet>((live, op) => liveBefore(op, live), end);
    if (start.size === starts[block]?.size) return;
    starts[block] = start;
    for (const previous of before.successors(block)) enqueue(previous);
  });
  const inside = body.blocks.map(({ ops }, block) => {
    const after: LiveSet[] = [];
    let live: LiveSet = ends[block] ?? new Set();
    for (let i = ops.length - 1; i >= 0; i--) {
      after[i] = live;
      const op = ops[i];
      if (op !== undefined) live = liveBefore(op, live);
    }
    return after;
  });
  return {
    atStart: (block) => starts[block] ?? bug("a block is missing"),
    after: (block, op) => inside[block]?.[op] ?? bug("an operation is missing"),
  };
}

/** The same set when nothing changes. */
function liveBefore(op: Op, after: LiveSet): LiveSet {
  const defined = definedBy(op);
  const used = new Set<LocalId>();
  forEachUse(op, (local) => used.add(local));
  const ends = defined !== null && after.has(defined) && !used.has(defined);
  if (!ends && [...used].every((local) => after.has(local))) return after;
  const live = new Set(after);
  if (ends) live.delete(defined);
  for (const local of used) live.add(local);
  return live;
}

function definedBy(op: Op): LocalId | null {
  switch (op.kind) {
    case "fresh":
    case "copy":
    case "bind":
    case "hold":
    case "setIndex":
    case "snapshot":
    case "arg":
      return op.local;
    case "edit":
      return op.result;
    case "call":
      return op.call.result;
    case "store":
      // The new value of a number can be made of the old one, which the `setIndex` after the store reads.
      return op.dst.steps.length === 0 && op.dst.root.kind === "local" && !op.fill && !op.scalar ? op.dst.root.local : null;
    case "read":
    case "capture":
    case "return":
    case "sorting":
    case "mark":
    case "bound":
    case "element":
    case "present":
      return null;
    default:
      return unreachable(op, "operation");
  }
}

function forEachUse(op: Op, use: (local: LocalId) => void): void {
  const ref = (place: Ref | null): void => {
    if (place === null) return;
    if (place.root.kind === "local") use(place.root.local);
    steps(place);
  };
  const steps = ({ steps: all }: Ref): void => {
    for (const step of all) {
      if (step.kind === "elem") index(step.index);
      else if (step.kind === "keyed") index(step.key);
    }
  };
  const index = (value: IndexExpr): void => {
    if (value.kind === "affine" && value.base !== null) use(value.base);
    else if (value.kind === "length") ref(value.array);
    else if (value.kind === "eitherEnd") index(value.position);
  };
  switch (op.kind) {
    case "fresh":
    case "mark":
    // What a test says about a variable that is not used afterwards is of no use either.
    case "bound":
      return;
    case "element":
      return index(op.position);
    case "present":
      return use(op.local);
    case "read":
    case "snapshot":
    case "hold":
      return ref(op.place);
    case "copy":
    case "bind":
    case "arg":
    case "return":
      return ref(op.src);
    case "capture":
      use(op.closure);
      return ref(op.src);
    case "store":
      ref(op.src);
      if (op.number !== undefined) index(op.number);
      return op.dst.steps.length === 0 && !op.fill ? steps(op.dst) : ref(op.dst);
    case "setIndex":
      return index(op.value);
    case "edit":
      ref(op.array);
      if (op.edit.kind === "insert" || op.edit.kind === "remove") index(op.edit.at);
      return;
    case "call": {
      const { args, captures, env, indices } = op.call;
      for (const local of [...args, ...captures.map(({ temp }) => temp), env]) if (local !== null) use(local);
      for (const value of indices) if (value !== null) index(value);
      return;
    }
    case "sorting":
      return use(op.array);
    default:
      return unreachable(op, "operation");
  }
}
