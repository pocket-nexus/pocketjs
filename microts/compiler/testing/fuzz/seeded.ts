// A defect that is put into a stage, to test the fuzzer: its verdict, its report and the
// command of the report have to name that stage. `--seeded owned:hang:.push(` makes the
// stage "owned" hang for every program whose text has `.push(`.

import type { Stage } from "./stages.ts";

const KINDS = ["different", "crash", "exit", "hang"] as const;

export interface Seeded {
  readonly stage: Stage;
  /** "exit": the process that runs the stage ends. */
  readonly kind: (typeof KINDS)[number];
  /** The programs with the defect are those with this text. */
  readonly text: string;
}

export function parseSeeded(given: string, stages: readonly Stage[]): Seeded {
  const [first = "", second = "", ...text] = given.split(":");
  const stage = stages.find((name) => name === first);
  const kind = KINDS.find((name) => name === second);
  if (stage === undefined || kind === undefined) throw new Error(`"${given}" is not of the form <${stages.join("|")}>:<${KINDS.join("|")}>:<text>`);
  return { stage, kind, text: text.join(":") };
}

export const seededText = ({ stage, kind, text }: Seeded): string => `${stage}:${kind}:${text}`;

/** The kind of the defect that the stage has for the program. Null: it has none. */
export function seededKind(seeded: Seeded | null, stage: Stage, source: string): Seeded["kind"] | null {
  return seeded !== null && seeded.stage === stage && source.includes(seeded.text) ? seeded.kind : null;
}

/** Runs the defect of the stage, except "different", which the results of the stage have. */
export function runSeeded(seeded: Seeded | null, stage: Stage, source: string): void {
  switch (seededKind(seeded, stage, source)) {
    case "crash":
      throw new Error(`seeded at ${stage}`);
    case "exit":
      process.exit(3);
    case "hang":
      for (;;);
    default:
  }
}
