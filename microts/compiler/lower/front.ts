/**
 * The front half of the compiler for one entry of a TypeScript program: source to verified
 * MIR in the phase "built". Every stage that can reject a program runs here; the stages
 * after it only transform.
 *
 * One session can hold several entries that share a TypeScript program. An error belongs
 * to the entry that was compiled when it was reported, so each call looks at the errors
 * it caused and not at those the session already had.
 */

import { analyzeAliases } from "../analysis/alias.ts";
import { analyzeClosures } from "../analysis/closures.ts";
import { monomorphise } from "../analysis/instantiate.ts";
import type { Session } from "../driver/session.ts";
import type { DialectHooks } from "../frontend/ts/hooks.ts";
import { lowerProgram, type ProgramEntry } from "../frontend/ts/program.ts";
import { TYPES } from "../frontend/ts/tables.ts";
import type { HirProgram } from "../hir/nodes.ts";
import { assertHirValid } from "../hir/verify.ts";
import { assert } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { TsProgram } from "../syntax/program.ts";
import { type LowerInput, tryLowerToMir } from "./program.ts";
import type { MirProgram } from "../mir/nodes.ts";

export interface FrontOutput {
  readonly mir: MirProgram;
  /** What the lowering read: the monomorphic HIR and the facts about it. */
  readonly input: LowerInput;
  readonly types: TypeInterner;
}

/** Null when a stage reported an error. The diagnostics are in the session. */
export function compileToMir(session: Session, program: TsProgram, entry: ProgramEntry, hooks: DialectHooks | null = null): FrontOutput | null {
  const input = analyseProgram(session, program, entry, hooks);
  const mir = input === null ? null : tryLowerToMir(input, session.diagnostics);
  return input === null || mir === null ? null : { mir, input, types: input.types };
}

/** Everything before the lowering. Null when a stage reported an error. */
export function analyseProgram(session: Session, program: TsProgram, entry: ProgramEntry, hooks: DialectHooks | null = null): LowerInput | null {
  const { diagnostics } = session;
  const before = diagnostics.errorCount;
  const isRejected = (): boolean => diagnostics.errorCount > before;

  const generic = lowerProgram(session, program, entry, hooks);
  if (generic === null || isRejected()) {
    assert(isRejected() || diagnostics.hasErrors, "the frontend gave no program and reported nothing");
    return null;
  }
  const types = session.table(TYPES);
  verify(session, generic, types);

  const mono = monomorphise(generic, types, diagnostics);
  if (isRejected()) return null;
  verify(session, mono.program, types);

  const closures = analyzeClosures(mono.program, types, diagnostics);
  if (isRejected()) return null;
  const alias = analyzeAliases(mono.program, types, closures, diagnostics);
  return isRejected() ? null : { mono, types, closures, alias };
}

function verify({ options }: Session, program: HirProgram, types: TypeInterner): void {
  if (options.verify) assertHirValid(program, types);
}
