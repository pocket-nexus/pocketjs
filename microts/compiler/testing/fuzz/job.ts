// A program as the judging process gets it.

import { guestFormOf } from "./guest-form.ts";
import { type Program, printProgram } from "./tree.ts";

export interface Job {
  /** The module the compiler gets. */
  readonly source: string;
  /** The script the guest runs (guest-form.ts). */
  readonly guest: string;
  /** The exported functions without parameters, in the order of the calls. */
  readonly cases: readonly string[];
}

export function jobOf(program: Program): Job {
  return jobOfSource(printProgram(program));
}

/** The job of a program, of a handwritten one and of a report: one text is one job. */
export function jobOfSource(source: string): Job {
  const { script, cases } = guestFormOf(source);
  return { source, guest: script, cases };
}
