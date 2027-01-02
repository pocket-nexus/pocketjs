// The native stage: the programs of a batch on which all earlier stages agree are emitted
// into one Cargo project, built once and run one after another.

import type { ForceSet } from "../../driver/force.ts";
import { caseUnit } from "../case-unit.ts";
import type { HeadlessCase } from "../cases.ts";
import { nativeRunner } from "../native.ts";
import { formatObservation } from "../observation.ts";
import { Batch } from "./batch.ts";
import { runGuest } from "./guest-script.ts";
import type { Job } from "./job.ts";
import type { Judge } from "./judge.ts";
import { compareLines, type Verdict, withForced } from "./oracle.ts";
import type { Judging } from "./shrink.ts";
import { toOwned } from "./stages.ts";

/** Judges programs up to the stage "native": with the judge of the earlier stages, then with one build for each form. */
export class NativeJudge implements Judging {
  /** `force`: the sets of forced forms, in place of those of the judge. */
  constructor(
    private readonly judge: Judge,
    private readonly force: readonly ForceSet[] = judge.options.force ?? [],
  ) {}

  async *run(jobs: readonly Job[], timeoutMs?: number): AsyncGenerator<Verdict> {
    yield* await judgeNative(jobs, await this.judge.all(jobs, timeoutMs, this.force), this.force);
  }
}

/**
 * `verdicts`: those of the stage "owned", which the result repeats for programs that have no native
 * run. Each program is built with the choices of the compiler and once for each set of forced forms.
 */
export async function judgeNative(jobs: readonly Job[], verdicts: readonly Verdict[], sets: readonly ForceSet[] = []): Promise<readonly Verdict[]> {
  const batch = new Batch(jobs.map(({ source }) => source));
  let judged = await judgeBuild(batch, jobs, verdicts, new Set());
  for (const force of sets) {
    const forced = await judgeBuild(batch, jobs, judged, force);
    judged = judged.map((plain, i) => {
      const verdict = forced[i];
      // A program with a verdict other than "equal" had no run, and keeps the verdict.
      return plain.kind !== "equal" || verdict === undefined ? plain : withForced(plain, verdict, force);
    });
  }
  return judged;
}

async function judgeBuild(batch: Batch, jobs: readonly Job[], verdicts: readonly Verdict[], force: ForceSet): Promise<readonly Verdict[]> {
  const nameOf = (i: number): string => `fuzz_${i}`;
  const cases = [...verdicts.entries()].flatMap(([i, verdict]): HeadlessCase[] => {
    const job = jobs[i];
    if (verdict.kind !== "equal" || job === undefined) return [];
    return [{ kind: "headless", name: nameOf(i), directory: import.meta.dir, entry: `${import.meta.dir}/${nameOf(i)}.ts`, functions: job.cases.map((name) => ({ name })), probes: [] }];
  });
  const runner = nativeRunner({
    suite: "fuzz",
    compile({ name, functions }) {
      const compiled = batch.compile(Number(name.slice("fuzz_".length)), force);
      if (compiled.kind !== "accepted") return { kind: "failed", message: "the program is not accepted again" };
      toOwned(compiled.built);
      return { kind: "unit", unit: caseUnit(compiled.built.unit, compiled.built.session, { name, functions: functions.map((fn) => fn.name), probes: [] }) };
    },
  });
  const outcomes = await runner.run(cases);
  return verdicts.map((verdict, i): Verdict => {
    const outcome = outcomes.get(nameOf(i));
    const job = jobs[i];
    if (outcome === undefined || job === undefined) return verdict;
    if (outcome.kind !== "observed") {
      // The position in the batch is no part of the cause: a smaller program has another one.
      const detail = (outcome.kind === "failed" ? outcome.message : outcome.reason).replaceAll(nameOf(i), "program");
      return { kind: "defect", class: "crash", stage: "native", detail };
    }
    const guest = runGuest(job);
    if (guest.kind === "excluded") return verdict;
    // The native process goes on after a trap; the comparison ends with it.
    const lines = outcome.observations.map((line) => (line.kind === "trap" ? `trap ${line.fn}` : formatObservation(line)));
    const end = lines.findIndex((line) => line.startsWith("trap "));
    return compareLines(guest.lines, end < 0 ? lines : lines.slice(0, end + 1), null, "native");
  });
}
