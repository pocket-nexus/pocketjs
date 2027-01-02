import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN } from "../support/span.ts";
import { forceNames, type ForceSet, isForceName } from "./force.ts";

export interface CompileOptions {
  /** Turns the representation warnings (a plain `number` as f64) into errors. */
  readonly strict: boolean;
  /** Runs the IR verifier of each stage after the stage. */
  readonly verify: boolean;
  readonly instrument: "none" | "trace";
  /**
   * For tests: the forms that replace a choice of the compiler. What a program does is the
   * same with every set. The configuration of an application has no member for it.
   */
  readonly force: ForceSet;
  /**
   * For tests: the lowering writes what the identity check of the interpreter compares
   * (`LowerInput.notes`). Default: off.
   */
  readonly identityNotes?: boolean;
  /** Names of the IR dumps to collect; each stage declares the names it can produce. */
  readonly emit?: readonly string[];
  /** Name of the last stage to run. */
  readonly stopAfter?: string;
  /** Depth limit of recursive calls in development builds. */
  readonly recursionLimit?: number;
}

export function completeOptions(input: Partial<CompileOptions> = {}): CompileOptions {
  return { strict: false, verify: false, instrument: "none", force: new Set(), ...input };
}

/** Stage and dump names are checked by the pipeline, which knows its stages. */
export function validateOptions(options: CompileOptions, diagnostics: Diagnostics): void {
  const { recursionLimit, force } = options;
  if (recursionLimit !== undefined && !isIntegerIn(recursionLimit, 1, Number.MAX_SAFE_INTEGER)) {
    diagnostics.error("MT0004", NO_SPAN, `recursionLimit must be a positive integer, not ${recursionLimit}`);
  }
  for (const name of force) {
    if (!isForceName(name)) diagnostics.error("MT0004", NO_SPAN, `force has the unknown name "${String(name)}"`, { notes: [`names: ${forceNames().join(", ")}`] });
  }
}

export function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
