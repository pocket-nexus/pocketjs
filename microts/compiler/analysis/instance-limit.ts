/**
 * The number of instances one source function may have. Two rules make an instance: a list of
 * type arguments (`instantiate.ts`) and a function bound to a parameter (`lower/instances.ts`).
 * A call that leads to two instances on every level of a nesting doubles the count per level,
 * so a program of a few lines reaches any number. The limit guards the time of the compiler and
 * an output nobody meant. It says nothing about the size of a program, which the linker checks.
 */

import type { DiagCode } from "../support/codes.ts";
import type { DiagnosticExtra } from "../support/diag.ts";
import type { DefId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";

export const MAX_INSTANCES = 1024;

/** How many names of a chain of calls a message has at each end. */
const CHAIN_END = 6;

/** Counts the instances of every definition of the program as written. */
export class InstanceCounts {
  private readonly counts = new Map<DefId, number>();

  /** Counts one more instance. False, and nothing is counted, when the definition has the most it may have. */
  add(def: DefId): boolean {
    const count = this.counts.get(def) ?? 0;
    if (count === MAX_INSTANCES) return false;
    this.counts.set(def, count + 1);
    return true;
  }
}

export interface LimitProblem {
  readonly code: DiagCode;
  readonly span: Span;
  readonly message: string;
  readonly extra: DiagnosticExtra;
}

/** What is reported at the call at `span`. `chain` has the names of the functions that lead to it, a root first. */
export function limitProblem(name: string, span: Span, chain: readonly string[], help: string): LimitProblem {
  const quoted = chain.map((caller) => `\`${caller}\``);
  const left = quoted.length - 2 * CHAIN_END;
  const shown = left > 1 ? [...quoted.slice(0, CHAIN_END), `${left} others`, ...quoted.slice(-CHAIN_END)] : quoted;
  return {
    code: "MT7044",
    span,
    message: `\`${name}\` needs more than ${MAX_INSTANCES.toLocaleString("en-US")} instances`,
    extra: { notes: shown.length === 0 ? [] : [`this call is reached through ${shown.join(", ")}`], help },
  };
}
