// Runs the case functions of a compiled program in the MIR interpreter.

import type { MirProgram } from "../../mir/nodes.ts";
import { Interpreter, type InterpHost, MirTrap } from "../../mir/interp.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { formatObservation } from "../observation.ts";

export type InterpOutcome =
  /** Ends with the first trap, as the lines of the guest do. */
  | { readonly kind: "observed"; readonly lines: readonly string[]; readonly isTrap: boolean; readonly message: string | null }
  | { readonly kind: "no end" }
  | { readonly kind: "crashed"; readonly error: Error };

/**
 * The steps for a program that took `ticks` on the guest. Both count what is made and what
 * is gone through; a body that runs once is one tick and a step for each statement in it and
 * in the code that stands for its expressions.
 */
export const stepsFor = (ticks: number): number => 100_000 + 40 * ticks;

export function runInterp(mir: MirProgram, types: TypeInterner, cases: readonly string[], stepLimit: number): InterpOutcome {
  const lines: string[] = [];
  let running = "init";
  const host: InterpHost = { log: (text) => void lines.push(formatObservation({ kind: "log", fn: running, text })), random: () => 0.5, now: () => 0 };
  try {
    const interp = new Interpreter(mir, types, host, { stepLimit });
    interp.init();
    for (const name of cases) {
      running = name;
      lines.push(formatObservation({ kind: "result", fn: name, text: interp.text(interp.callExport(name)) }));
    }
    return { kind: "observed", lines, isTrap: false, message: null };
  } catch (error) {
    if (error instanceof MirTrap && (error.reason === "step-limit" || error.reason === "recursion-limit")) return { kind: "no end" };
    if (error instanceof MirTrap) return { kind: "observed", lines: [...lines, `trap ${running}`], isTrap: true, message: `${error.reason}: ${error.message}` };
    return { kind: "crashed", error: error instanceof Error ? error : new Error(String(error)) };
  }
}
