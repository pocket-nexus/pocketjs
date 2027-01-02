// Runs the case functions of a compiled program in the MIR interpreter. In the phase "built"
// a read of something else than JavaScript has there is an error, whether or not it shows.

import type { MirProgram } from "../../mir/nodes.ts";
import { Interpreter, type InterpHost, MirTrap } from "../../mir/interp.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { formatObservation } from "../observation.ts";

export type InterpOutcome =
  /** Ends with the first trap, as the lines of the guest do. */
  | { readonly kind: "observed"; readonly lines: readonly string[]; readonly isTrap: boolean; readonly message: string | null }
  /** "depth": more calls are active at a time than the interpreter allows. */
  | { readonly kind: "no end"; readonly limit: "steps" | "depth" }
  | { readonly kind: "crashed"; readonly error: Error };

/** Calls that can be active at a time in the interpreter. */
const MOST_DEPTH = 1000;

/** A run of `depth` nested calls on the guest can need more than the interpreter allows: what the compiler makes of a call is a few calls at most. */
export const isDeep = (depth: number): boolean => depth > MOST_DEPTH / 4;

/**
 * The steps for a program that took `ticks` on the guest. Both count the operations that run,
 * and what is made and gone through; an operation is a few statements of the compiler.
 */
export const stepsFor = (ticks: number): number => 100_000 + 10 * ticks;

/** A program in the phase "built" has to be lowered with notes: its reads are compared with those of JavaScript. */
export function runInterp(mir: MirProgram, types: TypeInterner, cases: readonly string[], stepLimit: number): InterpOutcome {
  const lines: string[] = [];
  let running = "init";
  const host: InterpHost = { log: (text) => void lines.push(formatObservation({ kind: "log", fn: running, text })), random: () => 0.5, now: () => 0 };
  try {
    const interp = new Interpreter(mir, types, host, { stepLimit, depthLimit: MOST_DEPTH, checkIdentity: mir.phase === "built" });
    interp.init();
    for (const name of cases) {
      running = name;
      lines.push(formatObservation({ kind: "result", fn: name, text: interp.text(interp.callExport(name)) }));
    }
    return { kind: "observed", lines, isTrap: false, message: null };
  } catch (error) {
    if (error instanceof MirTrap && error.reason === "step-limit") return { kind: "no end", limit: "steps" };
    if (error instanceof MirTrap && error.reason === "recursion-limit") return { kind: "no end", limit: "depth" };
    if (error instanceof MirTrap) return { kind: "observed", lines: [...lines, `trap ${running}`], isTrap: true, message: `${error.reason}: ${error.message}` };
    return { kind: "crashed", error: error instanceof Error ? error : new Error(String(error)) };
  }
}
