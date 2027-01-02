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

/** For a program that ends in JavaScript. */
export const MOST_STEPS = 2_000_000;
/**
 * For a program that does not end there, which is expected not to end here either. It can add to an array
 * in each turn, so a step takes longer and longer.
 */
export const FEW_STEPS = 50_000;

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
