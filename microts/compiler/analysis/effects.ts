/**
 * The effect analysis: which capabilities each function needs, and how.
 *
 * `requiredCaps` of the verifier gives what one body needs from the places it touches,
 * the runtime operations it uses and the lists of its callees. The result here is the
 * least solution of those equations over the call graph, so the rule "capability"
 * accepts it and no function lists more than it uses.
 */

import type { CapId, FnId } from "../support/ids.ts";
import { type Graph, stronglyConnectedComponents } from "../support/graph.ts";
import type { CapMode, CapUse, MirProgram } from "../mir/nodes.ts";
import { requiredCaps } from "../mir/verify.ts";
import { calledFns } from "../mir/visit.ts";

/**
 * Replaces `MirFn.caps` of every function; what the lists held before has no influence.
 * Capabilities are in id order. Throws CompilerBug when a body needs a capability the
 * program does not have: the pass that emits a runtime operation adds its capability.
 */
export function computeEffects(program: MirProgram): void {
  const { fns } = program;
  // With the lists of all callees empty, the requirement of a body is that of its own statements.
  for (const fn of fns) fn.caps = [];
  const own = fns.map((fn) => requiredCaps(program, fn));
  const calls: Graph<FnId> = { size: fns.length, successors: (id) => calledFns(fns.get(id)) };
  // Callees come first. The members of a cycle call each other, so they need the same
  // capabilities: the union over the cycle. A call inside the cycle adds nothing to it.
  for (const { nodes } of stronglyConnectedComponents(calls)) {
    const needed = union([...nodes.map((id) => own.get(id)), ...nodes.flatMap((id) => [...calls.successors(id)].map((callee) => fns.get(callee).caps))]);
    for (const id of nodes) fns.get(id).caps = needed.map((use) => ({ ...use }));
  }
}

/** Each capability once, in id order, exclusive when one of the lists has it so. */
function union(lists: readonly (readonly CapUse[])[]): readonly CapUse[] {
  const modes = new Map<CapId, CapMode>();
  for (const { cap, mode } of lists.flat()) {
    if (modes.get(cap) !== "exclusive") modes.set(cap, mode);
  }
  return [...modes].map(([cap, mode]) => ({ cap, mode })).sort((a, b) => a.cap - b.cap);
}
