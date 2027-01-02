// The analysis of one function: the state at the start of every block, to a fixpoint, and
// then one pass in which every operation is recorded.

import { bug, unreachable } from "../support/assert.ts";
import { fromAdjacency, reverse } from "../support/graph.ts";
import type { LocalId } from "../support/ids.ts";
import type { Context, FnInfo, Sink, WriteRecord } from "./alias-context.ts";
import { type Event, EventLog, type Future } from "./alias-events.ts";
import type { LiveSet } from "./alias-liveness.ts";
import type { Op } from "./alias-ops.ts";
import type { Root } from "./alias-paths.ts";
import type { Dup } from "./alias-pairs.ts";
import { State } from "./alias-state.ts";
import type { Returned } from "./alias-summary.ts";
import { Transfer } from "./alias-transfer.ts";

export interface FnResult {
  /** The state at the start of every block that can be reached. */
  readonly starts: ReadonlyMap<number, State>;
  /** Null when no path returns. */
  readonly exit: State | null;
  readonly returned: Returned;
  /** A `return` names a place and another one does not: the function has to return values. */
  readonly needsPin: boolean;
  readonly sink: Sink;
}

export function runFunction(context: Context, fn: FnInfo, entry: readonly Dup[]): FnResult {
  const starts = statesFrom(context, fn, entry);
  const last = replay(context, fn, starts, null);
  return { starts, exit: starts.get(fn.body.exit) ?? null, returned: last.run.returned, needsPin: last.run.sawPlace && last.run.returned.kind === "value", sink: last.sink };
}

/** The pairs at the end of the function when those of `entry` exist at its start. */
export function pairsAfterRun(context: Context, fn: FnInfo, entry: readonly Dup[]): readonly Dup[] {
  return statesFrom(context, fn, entry).get(fn.body.exit)?.dups ?? [];
}

/** The state at the start of every block that can be reached. */
function statesFrom(context: Context, fn: FnInfo, entry: readonly Dup[]): ReadonlyMap<number, State> {
  const { blocks } = fn.body;
  const before = reverse(fromAdjacency(blocks.map(({ successors }) => successors)));
  const order = reversePostorder(fn);
  const starts = new Map<number, State>();
  const ends = new Map<number, State>();
  const first = new State(context.paths);
  first.dups = [...entry];
  const transfer = new Transfer(context, fn, null);

  const startOf = (block: number): State => {
    const state = block === 0 ? first.clone() : null;
    let joined = state;
    for (const previous of before.successors(block)) {
      const end = ends.get(previous);
      if (end === undefined) continue;
      if (joined === null) {
        joined = end.clone();
        joined.limitPairs();
      }
      else joined.join(end, false);
    }
    const start = joined ?? bug("a block is reached from nowhere");
    prune(fn, start, fn.live.atStart(block));
    return start;
  };

  const runBlock = (block: number, start: State): State => {
    const state = start.clone();
    blocks[block]?.ops.forEach((op, i) => {
      transfer.run(block, i, op, state);
      prune(fn, state, fn.live.after(block, i));
    });
    return state;
  };

  // The first outdated block in the order comes next, so a loop is stable before the code
  // behind it runs. With a pass over all blocks, one loop after another would each need a pass more.
  const places = new Map(order.map((block, place) => [block, place]));
  const outdated = new Set([0]);
  /**
   * Blocks that ran with the new pairs alone since they ran with all. What an operation makes
   * of a pair hardly depends on the others, and a loop that moves an object through n arrays,
   * one array on in each round, has n rounds with up to n * n / 2 pairs. Nothing rests on that:
   * when all is stable, each of these blocks runs with all pairs, and a pair that was missed
   * goes on from there.
   */
  const partial = new Set<number>();
  while (outdated.size + partial.size > 0) {
    const isCheck = outdated.size === 0;
    const place = Math.min(...(isCheck ? partial : outdated));
    outdated.delete(place);
    const block = order[place] ?? bug("a place has no block");
    const { loopHead, successors } = blocks[block] ?? bug("a block is missing");
    const old = starts.get(block);
    const end = ends.get(block);
    if (isCheck && old !== undefined && end !== undefined) {
      partial.delete(place);
      const state = runBlock(block, old);
      if (end.covers(state)) continue;
      state.addPairs(end);
      ends.set(block, state);
      for (const successor of successors) outdated.add(places.get(successor) ?? bug("a successor is not in the order"));
      continue;
    }
    let start = startOf(block);
    if (old !== undefined && loopHead) {
      const widened = old.clone();
      widened.join(start, true);
      start = widened;
    }
    if (old !== undefined && start.sameAs(old)) continue;
    const added = start.isLong && old?.isLong === true && end !== undefined ? start.addedTo(old) : null;
    if (added?.length === 0) continue;
    starts.set(block, start);
    if (added === null || end === undefined) {
      partial.delete(place);
      ends.set(block, runBlock(block, start));
    } else {
      partial.add(place);
      const state = end.clone();
      state.addPairs(runBlock(block, start.withPairs(added)));
      ends.set(block, state);
    }
    for (const successor of successors) outdated.add(places.get(successor) ?? bug("a successor is not in the order"));
  }
  return starts;
}

/** What one operation did, with the state before it. */
export interface Step {
  readonly op: Op;
  readonly block: number;
  readonly before: State;
  readonly run: Transfer;
  readonly writes: readonly WriteRecord[];
  readonly events: readonly Event[];
}

/** Runs every operation once from the states of the fixpoint, and records what it does. */
export function replay(context: Context, fn: FnInfo, starts: ReadonlyMap<number, State>, visit: ((step: Step) => void) | null): { readonly run: Transfer; readonly sink: Sink } {
  const sink: Sink = { log: new EventLog(fn.body, context.paths, (root) => atExit(fn, root)), writes: [], rewritten: new Set(), issues: [], reads: [], overlapped: [], shared: [], aliases: new Set(), passed: new Set() };
  const run = new Transfer(context, fn, sink);
  for (const block of reversePostorder(fn)) {
    const state = starts.get(block)?.clone() ?? bug("a block has no state");
    fn.body.blocks[block]?.ops.forEach((op, i) => {
      const before = visit === null || op.kind === "mark" ? state : state.clone();
      const position = sink.log.next(block);
      const writes = sink.writes.length;
      run.run(block, i, op, state);
      visit?.({ op, block, before, run, writes: sink.writes.slice(writes), events: sink.log.since(position) });
      prune(fn, state, fn.live.after(block, i));
    });
  }
  return { run, sink };
}

function prune(fn: FnInfo, state: State, live: LiveSet): void {
  const isLive = (local: LocalId): boolean => live.has(local);
  state.prune((root) => root.kind !== "local" || fn.outer.has(root.local) || live.has(root.local), isLive);
}

function atExit(fn: FnInfo, root: Root): Future {
  switch (root.kind) {
    case "local":
      return fn.outer.has(root.local) && !fn.detached.has(root.local) ? "caller" : "unread";
    case "old":
    case "foreign":
      return "caller";
    case "cell":
    case "global":
    case "ret":
    case "opaque":
      return "read";
    default:
      return unreachable(root, "root");
  }
}

/**
 * The blocks that can be reached, each one after its predecessors apart from loops. The head of
 * a loop names its body first and the code behind it last: the last successor is visited first,
 * which puts the whole body before the code behind the loop.
 */
function reversePostorder({ body }: FnInfo): readonly number[] {
  return postorder(0, (block) => body.blocks[block]?.successors.toReversed() ?? []).reverse();
}

/** The nodes that can be reached from `first`, each one after those it leads to apart from cycles. */
export function postorder(first: number, successors: (node: number) => readonly number[]): number[] {
  const out: number[] = [];
  const seen = new Set([first]);
  const stack = [{ node: first, next: successors(first)[Symbol.iterator]() }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const { done, value: node } = top.next.next();
    if (done === true) {
      out.push(top.node);
      stack.pop();
    } else if (!seen.has(node)) {
      seen.add(node);
      stack.push({ node, next: successors(node)[Symbol.iterator]() });
    }
  }
  return out;
}
