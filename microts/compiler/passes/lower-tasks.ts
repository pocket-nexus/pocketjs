/**
 * The task lowering, for programs without tasks: it checks that there is none and
 * advances the phase. The lowering of async functions replaces `rejectTasks`.
 *
 * This file also holds what every pass shares: its context and the change of phase.
 */

import { bug } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import { type MirFn, type MirPhase, type MirProgram, phaseAtLeast } from "../mir/nodes.ts";
import { rtOpInfo } from "../mir/rtops.ts";
import { forEachRvalue, usedRtOps } from "../mir/visit.ts";

/** What a pass works with besides the program. A pass is `(program, context) → void` and rewrites in place. */
export interface PassContext {
  /** The interner of the program's types. */
  readonly types: TypeInterner;
}

const PASS = "lower-tasks";

export function lowerTasks(program: MirProgram, _context: PassContext): void {
  expectPhase(program, "built", PASS);
  for (const { name } of program.tasks) unsupported(PASS, `the task "${name}"`);
  for (const fn of program.fns) rejectTasks(fn);
  advancePhase(program, "tasks-lowered", PASS);
}

function rejectTasks(fn: MirFn): void {
  if (fn.async) unsupported(PASS, `the async function "${fn.name}"`);
  forEachRvalue(fn, (value) => {
    if (value.kind === "await") unsupported(PASS, `an await in "${fn.name}"`);
  });
}

// Shared by the passes

/** A pass runs on the phase before its own. */
export function expectPhase(program: MirProgram, phase: MirPhase, pass: string): void {
  if (program.phase !== phase) bug(`the pass runs on the phase ${phase}, not ${program.phase}`, { pass });
}

/**
 * The end of a pass. No runtime operation may be left whose range of phases ends before
 * the new phase: the pass that ends its range is the one that lowers it.
 */
export function advancePhase(program: MirProgram, phase: MirPhase, pass: string): void {
  for (const fn of program.fns) {
    for (const op of usedRtOps(fn)) {
      if (!phaseAtLeast(rtOpInfo(op).until, phase)) unsupported(pass, `the operation "${op}" in "${fn.name}"`);
    }
  }
  program.phase = phase;
}

/** The program uses a feature whose lowering does not exist. */
export function unsupported(pass: string, what: string): never {
  return bug(`${pass} has no lowering for ${what}`, { pass });
}
