/**
 * Simplification: constant folding, copy propagation of temporaries, removal of dead and
 * unreachable code, flattening of blocks, and tests whose outcome the statement before them
 * decides. It makes the output readable; rustc does the optimisation, and no other pass
 * depends on this one.
 *
 * In the phase "owned" the functions that no call reaches go too: see simplify-unreached.ts.
 * The ids of functions are then other ones than before.
 *
 * It runs on a valid program of any phase, keeps the phase, and keeps what the program
 * does, traps included. Each rule is stated where it is implemented:
 * simplify-fold.ts, simplify-forward.ts and simplify-dead.ts, on the answers of
 * simplify-storage.ts, and simplify-fuse.ts. In the phase "owned" the copies are brought up
 * to date with what is left: see ownership/settle.ts.
 */

import { computeEffects } from "../analysis/effects.ts";
import type { MirFn, MirProgram } from "../mir/nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import { settleCopies } from "./ownership/settle.ts";
import type { PassContext } from "./pass-context.ts";
import { removeDead, straighten } from "./simplify-dead.ts";
import { forwardTemporaries } from "./simplify-forward.ts";
import { fuseTests } from "./simplify-fuse.ts";
import { compactLocals } from "./simplify-locals.ts";
import { removeUnreached } from "./simplify-unreached.ts";

export function simplify(program: MirProgram, { types }: PassContext): void {
  const changed = new Set<MirFn>();
  let pending: readonly MirFn[] = [...program.fns];
  while (pending.length > 0) {
    const rewritten = pending.filter((fn) => simplifyBody(program, fn, types));
    for (const fn of rewritten) changed.add(fn);
    pending = program.phase === "owned" ? settleCopies(program, types, rewritten) : [];
  }
  for (const fn of changed) program.fns.set(fn.id, compactLocals(fn));
  // A deleted read can have been the only use of a capability.
  if (changed.size > 0) computeEffects(program);
  if (program.phase === "owned") removeUnreached(program);
}

/**
 * Repeats the rewrites until none applies. Each one deletes a statement, turns an
 * operator into a constant, drops the target of an evaluation or takes a test away, so the
 * repetition ends.
 */
function simplifyBody(program: MirProgram, fn: MirFn, types: TypeInterner): boolean {
  const { body } = fn;
  if (body === null) return false;
  let changed = false;
  for (;;) {
    const forwarded = forwardTemporaries(program, fn, body, types);
    const straightened = straighten(fn, body);
    const removed = removeDead(program, fn, body, types);
    const fused = program.phase !== "owned" && fuseTests(fn, body);
    if (!forwarded && !straightened && !removed && !fused) return changed;
    changed = true;
  }
}
