// The analysis of one function: the state at the start of every block, to a fixpoint, and
// then one pass in which every operation is recorded.

import { bug, unreachable } from "../support/assert.ts";
import { fromAdjacency, reverse } from "../support/graph.ts";
import type { LocalId } from "../support/ids.ts";
import type { Context, FnInfo, Sink } from "./alias-context.ts";
import { EventLog, type Future } from "./alias-events.ts";
import type { LiveSet } from "./alias-liveness.ts";
import type { Root } from "./alias-paths.ts";
import { type Dup, State } from "./alias-state.ts";
import type { Returned } from "./alias-summary.ts";
import { Transfer } from "./alias-transfer.ts";

export interface FnResult {
  /** Null when no path returns. */
  readonly exit: State | null;
  readonly returned: Returned;
  /** A `return` names a place and another one does not: the function has to return values. */
  readonly needsPin: boolean;
  readonly sink: Sink;
}

export function runFunction(context: Context, fn: FnInfo, entry: readonly Dup[]): FnResult {
  const { blocks, exit } = fn.body;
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
      if (joined === null) joined = end.clone();
      else joined.join(end, false);
    }
    const start = joined ?? bug("a block is reached from nowhere");
    prune(fn, start, fn.live.atStart(block));
    return start;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const block of order) {
      const { ops, loopHead } = blocks[block] ?? bug("a block is missing");
      const old = starts.get(block);
      let start = startOf(block);
      if (old !== undefined && loopHead) {
        const widened = old.clone();
        widened.join(start, true);
        start = widened;
      }
      if (old !== undefined && start.sameAs(old)) continue;
      changed = true;
      starts.set(block, start);
      const state = start.clone();
      ops.forEach((op, i) => {
        transfer.run(block, i, op, state);
        prune(fn, state, fn.live.after(block, i));
      });
      ends.set(block, state);
    }
  }

  const sink: Sink = { log: new EventLog(fn.body, context.paths, (root) => atExit(fn, root)), writes: [], rewritten: new Set(), issues: [], reads: [], aliases: new Set() };
  const last = new Transfer(context, fn, sink);
  for (const block of order) {
    const state = starts.get(block)?.clone() ?? bug("a block has no state");
    blocks[block]?.ops.forEach((op, i) => {
      last.run(block, i, op, state);
      prune(fn, state, fn.live.after(block, i));
    });
  }
  return { exit: starts.get(exit) ?? null, returned: last.returned, needsPin: last.sawPlace && last.returned.kind === "value", sink };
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

/** The blocks that can be reached, each one after its predecessors apart from loops. */
function reversePostorder({ body }: FnInfo): readonly number[] {
  const out: number[] = [];
  const seen = new Set([0]);
  const stack = [{ block: 0, next: 0 }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const successor = body.blocks[top.block]?.successors[top.next++];
    if (successor === undefined) {
      out.push(top.block);
      stack.pop();
    } else if (!seen.has(successor)) {
      seen.add(successor);
      stack.push({ block: successor, next: 0 });
    }
  }
  return out.reverse();
}
