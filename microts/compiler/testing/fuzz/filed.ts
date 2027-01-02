// Reduces the programs that show a defect and writes the reports.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { forceText } from "../../driver/force.ts";
import { jobOf } from "./job.ts";
import type { Judge } from "./judge.ts";
import { NativeJudge } from "./native-batch.ts";
import type { Verdict } from "./oracle.ts";
import { causeIn, causeKey, type DefectVerdict, isDefect, REPORT_PREFIXES, type Report, reportPrefix, reportText, shapeOf } from "./report.ts";
import { type Judging, shrink } from "./shrink.ts";
import { type Program, printProgram } from "./tree.ts";

/** While a program that does not end is reduced, one that takes this long counts as one of its kind. */
const HANG_MS = 2_500;
/** Time for the reduction of one program. At the stage "native" each step is a build; of a hang each step that holds takes HANG_MS. */
const BUDGET_MS = { native: 240_000, hang: 100_000, other: 60_000 } as const;

/**
 * What tells whether a smaller program still shows the verdict. A defect of the stage "native"
 * needs builds: one with the choices of the compiler, and one with the forced forms of the verdict.
 */
export function judgeFor(verdict: Verdict, judge: Judge): Judging {
  // A hang is one of the emitter, which the judge runs.
  if (verdict.kind !== "defect" || verdict.stage !== "native" || verdict.class === "hang") return judge;
  return new NativeJudge(judge, (judge.options.force ?? []).filter((force) => forceText(force) === verdict.force));
}

const hangMsOf = (verdict: Verdict): number | undefined => (verdict.kind === "defect" && verdict.class === "hang" ? HANG_MS : undefined);

/** The smallest program with the cause of the verdict that was found in the time. */
export async function reduce(program: Program, verdict: Verdict, judge: Judging, budgetMs?: number): Promise<Program> {
  const cause = causeKey(verdict);
  const hangMs = hangMsOf(verdict);
  const kind = hangMs !== undefined ? "hang" : verdict.kind === "defect" && verdict.stage === "native" ? "native" : "other";
  return shrink(program, judge, (other) => causeKey(other) === cause, { budgetMs: budgetMs ?? BUDGET_MS[kind], ...(hangMs === undefined ? {} : { hangMs }) });
}

/** The reports in the output directory. Two programs of one shape with one cause are one report. */
export class Filed {
  private readonly known = new Set<string>();

  /** `options`: those of the command that found the defects, which the command of a report repeats. */
  constructor(
    private readonly directory: string | null,
    private readonly options: Pick<Report, "timeoutMs" | "seeded"> = {},
  ) {
    if (directory === null || !existsSync(directory)) return;
    for (const file of readdirSync(directory)) {
      const report = join(directory, file);
      const program = report.replace(/\.md$/, ".ts");
      if (program === report || !REPORT_PREFIXES.some((prefix) => file.startsWith(prefix)) || !existsSync(program)) continue;
      const cause = causeIn(readFileSync(report, "utf8"));
      if (cause !== null) this.known.add(keyOf(cause, readFileSync(program, "utf8")));
    }
  }

  /**
   * Files the smaller program when it shows the cause of the verdict in a run of its own, else
   * the program that was found. Returns what to print. A hang is run again with the time of the
   * command, which is longer than that of a step of the reduction.
   */
  async add(found: Program, verdict: DefectVerdict, smaller: Program, judge: Judging): Promise<string> {
    const again = await first(judge.run([jobOf(smaller)]));
    const isSame = again !== undefined && isDefect(again) && causeKey(again) === causeKey(verdict);
    const shown = isSame ? { program: smaller, verdict: again } : { program: found, verdict };
    const note = isSame ? "" : "  the reduced program does not show the defect when it runs again, so the program is filed as it was found\n";
    return note + this.file(shown.program, shown.verdict, printProgram(found));
  }

  private file(program: Program, verdict: DefectVerdict, found: string): string {
    const source = printProgram(program);
    const key = keyOf(causeKey(verdict), source);
    if (this.known.has(key)) return "  a program of this shape with this cause is reported";
    this.known.add(key);
    if (this.directory === null) return `${source}\n${verdict.detail}`;
    const name = this.free(`${reportPrefix(verdict.stage)}${verdict.class}`);
    const file = join(this.directory, `${name}.ts`);
    writeFileSync(file, source);
    const { seed, profile } = program;
    writeFileSync(
      join(this.directory, `${name}.md`),
      reportText({ class: verdict.class, source, verdict, seed, profile, isReduced: source !== found, file: relative(process.cwd(), file), ...this.options }),
    );
    return `  reported in ${join(this.directory, name)}.md`;
  }

  private free(name: string): string {
    for (let n = 1; ; n++) if (this.directory === null || !existsSync(join(this.directory, `${name}-${n}.md`))) return `${name}-${n}`;
  }
}

/** A program that shows a second defect, or the same one in another stage, has a report of its own. */
const keyOf = (cause: string, source: string): string => `${cause}\n${shapeOf(source)}`;

async function first(verdicts: AsyncIterable<Verdict>): Promise<Verdict | undefined> {
  for await (const verdict of verdicts) return verdict;
  return undefined;
}
