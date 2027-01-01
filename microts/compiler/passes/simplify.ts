/**
 * Simplification: constant folding, copy propagation of temporaries, removal of dead and
 * unreachable code, flattening of blocks. It makes the output readable; rustc does the
 * optimisation, and no other pass depends on this one.
 *
 * It runs on a valid program of any phase, keeps the phase, and keeps what the program
 * does, traps included. Each rule is stated where it is implemented:
 * simplify-fold.ts, simplify-forward.ts and simplify-dead.ts, on the answers of
 * simplify-storage.ts.
 */

import { computeEffects } from "../analysis/effects.ts";
import type { MirFn, MirProgram } from "../mir/nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { PassContext } from "./lower-tasks.ts";
import { removeDead, straighten } from "./simplify-dead.ts";
import { forwardTemporaries } from "./simplify-forward.ts";
import { compactLocals } from "./simplify-locals.ts";

export function simplify(program: MirProgram, { types }: PassContext): void {
  let changed = false;
  for (const [id, fn] of program.fns.entries()) {
    if (!simplifyBody(program, fn, types)) continue;
    program.fns.set(id, compactLocals(fn));
    changed = true;
  }
  // A deleted read can have been the only use of a capability.
  if (changed) computeEffects(program);
}

/**
 * Repeats the rewrites until none applies. Each one deletes a statement, turns an
 * operator into a constant or drops the target of an evaluation, so the repetition ends.
 */
function simplifyBody(program: MirProgram, fn: MirFn, types: TypeInterner): boolean {
  const { body } = fn;
  if (body === null) return false;
  let changed = false;
  for (;;) {
    const forwarded = forwardTemporaries(program, fn, body, types);
    const straightened = straighten(program, fn, body);
    const removed = removeDead(program, fn, body, types);
    if (!forwarded && !straightened && !removed) return changed;
    changed = true;
  }
}
