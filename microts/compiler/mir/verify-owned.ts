/**
 * The verifier of the phase "owned": whether the borrow checker of Rust accepts what the
 * emitter writes for each statement, and whether every copy is one the program needs. It
 * follows the rules in OWNED_RULES and knows nothing of the pass that chose the modes.
 *
 * `verifyMir` comes first: a program with an issue there has no meaning here. Within one
 * function the checks are independent of each other.
 */

import { bug, CompilerBug } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirProgram } from "./nodes.ts";
import { printFn } from "./print.ts";
import { checkBorrows } from "./verify-owned-borrows.ts";
import { checkClones } from "./verify-owned-clones.ts";
import { checkModes } from "./verify-owned-modes.ts";
import { checkMoves } from "./verify-owned-moves.ts";
import { OwnedNames } from "./verify-owned-names.ts";
import { checkOutlives } from "./verify-owned-scope.ts";
import { OwnedContext, type OwnedIssue } from "./verify-owned-report.ts";

export { OWNED_RULES, type OwnedIssue, type OwnedRule } from "./verify-owned-report.ts";

/** Every violation, in the order of the functions. */
export function verifyOwned(program: MirProgram, types: TypeInterner): readonly OwnedIssue[] {
  if (program.phase !== "owned") return bug(`the ownership rules hold in the phase owned, not ${program.phase}`);
  const cx = new OwnedContext(program, types);
  for (const fn of program.fns) {
    if (fn.body === null) continue;
    const names = new OwnedNames(program, types, fn, fn.body);
    checkModes(cx, names);
    checkMoves(cx, names);
    checkBorrows(cx, names);
    checkOutlives(cx, names);
    checkClones(cx, names);
  }
  return cx.issues;
}

/** Throws CompilerBug with every violation. `passName` is the pass that produced the program. */
export function assertOwned(program: MirProgram, types: TypeInterner, passName: string): void {
  const issues = verifyOwned(program, types);
  const [first] = issues;
  if (first === undefined) return;
  const lines = issues.map(({ rule, message, fn, stmt }) => `  [${rule}] in "${program.fns.get(fn).name}": ${message}\n      at ${stmt}`);
  throw new CompilerBug(`the program breaks the ownership rules after "${passName}":\n${lines.join("\n")}`, { pass: passName, detail: printFn(program.fns.get(first.fn), program, types) });
}
