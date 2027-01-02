// The unit of a case for the native runners of the suite and of the fuzzer. The emit stage of
// the driver writes the module with the session of the compilation, so a forced form or a
// target setting that the stage reads is in the code that runs.

import { type CaseShape, emitCaseUnit } from "../backend/rust/emit-case.ts";
import type { Session } from "../driver/session.ts";
import { emitStage, type MirUnit } from "../driver/stages-mir.ts";
import { renderDiagnostic } from "../support/diag.ts";
import type { NativeCaseUnit } from "./native-project.ts";

/**
 * `unit` is in the phase "owned", and the directory of its application is that of the case.
 * Throws when the emitter breaks an invariant or reports an error.
 */
export function caseUnit(unit: MirUnit, session: Session, shape: Omit<CaseShape, "directory">): NativeCaseUnit {
  return emitCaseUnit(unit.mir, unit.types, shape, (canon) => {
    const emitted = emitStage.run({ ...unit, canon }, session);
    if (emitted === null || session.diagnostics.hasErrors) {
      throw new Error(session.diagnostics.sorted().map((diagnostic) => renderDiagnostic(diagnostic, session.sources)).join("\n"));
    }
    return emitted.module;
  });
}
