// The stages a program is taken through, and the passes from MIR in the phase "built" to
// owned MIR, which are the stages of the driver.

import type { Session } from "../../driver/session.ts";
import { lowerToMir } from "../../lower/program.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import { bug } from "../../support/assert.ts";
import { mirStagesFrom, type MirUnit } from "../../driver/stages-mir.ts";

/**
 * How far a program is taken, in order. Each stage includes the ones before it.
 * - "built": the compiler up to MIR of the phase "built", and that MIR in the interpreter.
 * - "owned": the passes up to the phase "owned", and that MIR in the interpreter.
 * - "native": the emitter, rustc and the native program.
 */
export const STAGES = ["built", "owned", "native"] as const;
export type Stage = (typeof STAGES)[number];

/** A program in the phase "built" and the session that compiled it. */
export interface Built {
  readonly unit: MirUnit;
  readonly session: Session;
}

/** The program lowered once more, with what the identity check compares. Later stages have the one without it, as in a build. */
export function withNotes({ unit: { mono, types, closures, alias } }: Built): MirProgram {
  if (mono === undefined || closures === undefined || alias === undefined) return bug("a program is lowered from the results of its analyses");
  return lowerToMir({ mono, types, closures, alias, notes: true });
}

/** Takes the program to the phase "owned" in place. Throws CompilerBug when a pass breaks an invariant. */
export function toOwned({ unit, session }: Built): void {
  for (const stage of mirStagesFrom("built")) {
    stage.run(unit, session);
    stage.verify?.(unit, session);
  }
}
