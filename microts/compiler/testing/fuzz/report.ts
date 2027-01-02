// Groups verdicts by cause, and the text of a report.

import { unreachable } from "../../support/assert.ts";
import type { Stage, Verdict } from "./oracle.ts";
import { type Seeded, seededText } from "./seeded.ts";

/** What is printed for a verdict. Verdicts with one cause can have several texts: `causeKey` tells causes apart. */
export function causeOf(verdict: Verdict): string {
  switch (verdict.kind) {
    case "equal":
      return verdict.trapped ? "equal, both trap" : "equal";
    case "rejected":
      return `${verdict.code} ${template(verdict.message)}`;
    case "excluded":
      return `excluded: ${verdict.reason}`;
    case "ill-typed":
      return `ill-typed: ${template(verdict.errors[0]?.replace(/^line \d+: /, "") ?? "")}`;
    case "defect": {
      switch (verdict.class) {
        case "different":
        case "trap":
          return verdict.cause === undefined ? whereOf(verdict) : `${whereOf(verdict)}: ${verdict.cause}`;
        case "hang":
          return whereOf(verdict);
        case "crash":
        case "rejected":
          // The message, and of a crash the place in the compiler that gave it.
          return `${whereOf(verdict)}: ${template(verdict.detail)}`;
        default:
          return unreachable(verdict.class, "class");
      }
    }
    default:
      return unreachable(verdict, "verdict");
  }
}

const whereOf = ({ class: name, stage, force }: DefectVerdict): string => `${name} at ${stage}${force === undefined ? "" : ` --force ${force}`}`;

/**
 * Two verdicts with one key are likely to have one cause: of a crash the key is the place in
 * the compiler, because its message has names of the program.
 */
export function causeKey(verdict: Verdict): string {
  return verdict.kind === "defect" && verdict.cause !== undefined ? `${whereOf(verdict)}: ${verdict.cause}` : causeOf(verdict);
}

/** A message without the names and numbers of the program it is about. */
export function template(message: string): string {
  return message
    .split("\n")
    .slice(0, 2)
    .join(" ")
    .replaceAll(/`[^`]*`|'[^']*'|"[^"]*"/g, "`…`")
    .replaceAll(/\b[a-z]+\d+(\.[\w[\]$!?]+)*/g, "…")
    .replaceAll(/\b\d+\b/g, "N");
}

/** The program with its names numbered in the order they occur, and every numeral as 1. Equal for programs that differ in names and numbers only. */
export function shapeOf(source: string): string {
  const names = new Map<string, string>();
  return source
    .replaceAll(/\b[a-z]+\d+\b/gi, (name) => {
      const known = names.get(name) ?? `x${names.size}`;
      names.set(name, known);
      return known;
    })
    .replaceAll(/\b\d+\b/g, "1")
    .trim();
}

/** The area of the compiler that owns a stage. Its name is the first part of the name of a report. */
const AREAS: Readonly<Record<Stage, string>> = { built: "front", owned: "own", native: "back" };

/** What the names of the reports of an area start with. */
export const reportPrefix = (stage: Stage): string => `${AREAS[stage]}-fuzz-`;
export const REPORT_PREFIXES: readonly string[] = Object.values(AREAS).map((area) => `${area}-fuzz-`);

/** What the line of a report with the key of its cause starts with. */
const CAUSE_LINE = "Cause: ";

/** The key of the cause that a report names. Null: the text is no report. */
export const causeIn = (report: string): string | null => report.split("\n").find((line) => line.startsWith(CAUSE_LINE))?.slice(CAUSE_LINE.length) ?? null;

export type DefectVerdict = Extract<Verdict, { readonly kind: "defect" }>;

export interface Report {
  readonly class: string;
  readonly source: string;
  readonly verdict: DefectVerdict;
  /** Whether the source is smaller than the program of the seed. */
  readonly isReduced: boolean;
  readonly seed: number;
  readonly profile: string;
  /** The path of the program beside the report. */
  readonly file: string;
  /** The time for a stage, when it is not that of the command. */
  readonly timeoutMs?: number;
  readonly seeded?: Seeded;
}

const EXPECTED: Readonly<Record<DefectVerdict["class"], string>> = {
  different: "The compiler accepted the program, so each function gives the value it has in JavaScript, where every name of an object shows every write to it. A program for which that cannot be proven is rejected with a diagnostic.",
  trap: "An accepted program traps exactly where JavaScript throws. (`x!` on an absent value and a write outside of an array trap natively too; the fuzzer counts these as traps of both.)",
  crash: "A program the frontend accepts is compiled, or rejected with a diagnostic at the span that causes it, and the native program ends as the source does. An internal error is a defect.",
  hang: "Each stage ends for every program, in a time that fits the size of the program.",
  rejected: "A program the compiler accepts with its own choices is accepted with every form that a test can force: a forced form replaces a choice, and the language is the same.",
};

export function reportText({ class: name, source, verdict, isReduced, seed, profile, file, timeoutMs, seeded }: Report): string {
  const options = [
    `--file ${file} --stage ${verdict.stage}`,
    ...(verdict.force === undefined ? [] : [`--force ${verdict.force}`]),
    ...(timeoutMs === undefined ? [] : [`--timeout ${timeoutMs}`]),
    ...(seeded === undefined ? [] : [`--seeded ${shellWord(seededText(seeded))}`]),
  ];
  return `# ${AREAS[verdict.stage]}-fuzz: ${name}

Found by the source-level fuzzer (seed ${seed}, profile ${profile})${isReduced ? ", then reduced" : " and not reduced"}. Stage: \`${verdict.stage}\`${verdict.force === undefined ? "" : `, with the forced forms \`${verdict.force}\` and not without them`}.

${CAUSE_LINE}${causeKey(verdict)}

## 1. Program

\`\`\`ts
${source.trim()}
\`\`\`

## 2. Command

\`\`\`
.pocket-build/validation/microts-rewrite/scratch/heavy.sh 120 bun microts/compiler/testing/fuzz/main.ts ${options.join(" ")}
\`\`\`

## 3. What happened

\`\`\`
${verdict.detail}
\`\`\`

## 4. What should happen

${EXPECTED[verdict.class]}
`;
}

const shellWord = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export function isDefect(verdict: Verdict): verdict is DefectVerdict {
  return verdict.kind === "defect";
}
