// The passes from MIR in the phase "built" to owned MIR, which are the stages of the driver.

import type { Session } from "../../driver/session.ts";
import { mirStagesFrom, type MirUnit } from "../../driver/stages-mir.ts";

/** A program in the phase "built" and the session that compiled it. */
export interface Built {
  readonly unit: MirUnit;
  readonly session: Session;
}

/** Takes the program to the phase "owned" in place. Throws CompilerBug when a pass breaks an invariant. */
export function toOwned({ unit, session }: Built): void {
  for (const stage of mirStagesFrom("built")) {
    stage.run(unit, session);
    stage.verify?.(unit, session);
  }
}
