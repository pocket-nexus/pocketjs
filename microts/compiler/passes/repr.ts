/**
 * Representation selection. Every string location is an owned string and no aggregate is
 * a static, so the pass changes nothing but the phase.
 */

import type { MirProgram } from "../mir/nodes.ts";
import { advancePhase, expectPhase } from "./lower-tasks.ts";
import type { PassContext } from "./pass-context.ts";

const PASS = "repr";

export function selectRepr(program: MirProgram, _context: PassContext): void {
  expectPhase(program, "reactive-lowered", PASS);
  advancePhase(program, "repr-selected", PASS);
}
