// A program as the judging process gets it.

import { type Program, printProgram } from "./tree.ts";

export interface Job {
  /** The module the compiler gets. */
  readonly source: string;
  /** The script the guest runs, with the checks of `guest-script.ts`. */
  readonly guest: string;
  /** The exported functions without parameters, in the order of the calls. */
  readonly cases: readonly string[];
}

export function jobOf(program: Program): Job {
  return { source: printProgram(program, "source"), guest: printProgram(program, "guest"), cases: program.cases };
}

/** The job of a handwritten program or of a report. Its guest has no checks of its own. */
export function jobOfSource(source: string): Job {
  const marker = "export function ";
  const cases = source.split("\n").flatMap((line) => (line.startsWith(`${marker}case_`) ? [line.slice(marker.length, line.indexOf("("))] : []));
  const guest = source.split("\n").map((line) => (line.startsWith("export ") ? line.slice("export ".length) : line)).join("\n");
  return { source, guest, cases };
}
