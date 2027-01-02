// The functions that can recurse. Nothing else makes the stack of a program grow without a
// bound that is known when it is built, so the emitter writes the check of the stack for
// these functions alone.

import type { FnId } from "../support/ids.ts";
import { type Graph, stronglyConnectedComponents } from "../support/graph.ts";
import type { MirProgram } from "./nodes.ts";
import { calledFns } from "./walk.ts";

/**
 * The functions on a cycle of the call graph: each can be called again while an earlier call
 * of it has not returned.
 *
 * MIR calls functions by their id. A call of a function value, of a stored lambda or of a
 * method of an interface is a `match` over the members with a call in each arm, and so an
 * edge to each member; a callback of a function of the program is passed as such a value, or
 * the function has a version with the call inside. The body of a `sortBy` belongs to the
 * function that contains it, so a comparison that calls this function is an edge to itself.
 */
export function recursiveFns(program: MirProgram): ReadonlySet<FnId> {
  const graph: Graph<FnId> = {
    size: program.fns.length,
    successors: (id) => calledFns(program.fns.get(id)),
  };
  return new Set(stronglyConnectedComponents(graph).flatMap(({ nodes, cyclic }) => (cyclic ? nodes : [])));
}
