// The native stage: the programs of a batch on which all earlier stages agree are emitted
// into one Cargo project, built once and run one after another.

import type { ForceSet } from "../../driver/force.ts";
import { caseUnit } from "../case-unit.ts";
import type { HeadlessCase } from "../cases.ts";
import { type NativeCompilation, nativeRunner } from "../native.ts";
import { formatObservation } from "../observation.ts";
import { Batch } from "./batch.ts";
import { type GuestOutcome, runGuest } from "./guest-script.ts";
import type { Job } from "./job.ts";
import type { Judge } from "./judge.ts";
import { compareRun, describeError, isTrap, type Verdict, withForced } from "./oracle.ts";
import { type Seeded, seededKind } from "./seeded.ts";
import type { Judging } from "./shrink.ts";
import { type Stage, toOwned } from "./stages.ts";

/** Judges programs up to the stage "native": with the judge of the earlier stages, then with one build for each form. */
export class NativeJudge implements Judging {
  /** `force`: the sets of forced forms, in place of those of the judge. */
  constructor(
    private readonly judge: Judge,
    private readonly force: readonly ForceSet[] = judge.options.force ?? [],
  ) {}

  async *run(jobs: readonly Job[], timeoutMs?: number): AsyncGenerator<Verdict> {
    yield* await judgeNative(jobs, await this.judge.all(jobs, timeoutMs, this.force), this.force, this.judge.options.seeded ?? null);
  }
}

/**
 * `verdicts`: those of the judge, which the result repeats for programs that have no native
 * run. The judge has taken the other programs through the emitter, so it ends here too. Each program is built with the choices of the compiler and once for each set of forced forms.
 */
export async function judgeNative(jobs: readonly Job[], verdicts: readonly Verdict[], sets: readonly ForceSet[] = [], seeded: Seeded | null = null): Promise<readonly Verdict[]> {
  const batch = new Batch(jobs.map(({ source }) => source));
  let judged = await judgeBuild(batch, jobs, verdicts, new Set(), seeded);
  for (const force of sets) {
    const forced = await judgeBuild(batch, jobs, judged, force, seeded);
    judged = judged.map((plain, i) => {
      const verdict = forced[i];
      // A program with a verdict other than "equal" had no run, and keeps the verdict.
      return plain.kind !== "equal" || verdict === undefined ? plain : withForced(plain, verdict, force);
    });
  }
  return judged;
}

type GuestRun = Extract<GuestOutcome, { readonly kind: "observed" }>;

async function judgeBuild(batch: Batch, jobs: readonly Job[], verdicts: readonly Verdict[], force: ForceSet, seeded: Seeded | null): Promise<readonly Verdict[]> {
  const nameOf = (i: number): string => `fuzz_${i}`;
  /** The runs on the guest of the programs that are built. */
  const guests = new Map<number, GuestRun>();
  for (const [i, job] of jobs.entries()) {
    const guest = verdicts[i]?.kind === "equal" ? runGuest(job) : null;
    if (guest?.kind === "observed") guests.set(i, guest);
  }
  /** The defects that a stage before the emitter shows here. The judge saw none, so it compiled another way. */
  const earlier = new Map<number, Verdict>();
  const runner = nativeRunner({
    suite: "fuzz",
    compile({ name, functions }) {
      const i = Number(name.slice("fuzz_".length));
      const failed = (stage: Stage, error: unknown): NativeCompilation => {
        const detail = describeError(error);
        earlier.set(i, { kind: "defect", class: "crash", stage, detail });
        return { kind: "failed", message: detail };
      };
      const compiled = batch.compile(i, force);
      if (compiled.kind !== "accepted") return failed("built", compiled.kind === "crashed" ? compiled.error : "the program is not accepted again");
      try {
        toOwned(compiled.built);
      } catch (error) {
        return failed("owned", error);
      }
      const unit = caseUnit(compiled.built.unit, compiled.built.session, { name, functions: functions.map((fn) => fn.name), probes: [] });
      const isSeeded = seededKind(seeded, "native", jobs[i]?.source ?? "") === "different";
      return { kind: "unit", unit: isSeeded ? { ...unit, entries: unit.entries.map(({ fn }) => ({ fn, call: '"seeded"' })) } : unit };
    },
  });
  // The program calls the functions the guest has called, so it ends with the one that traps there.
  const cases = [...guests].map(([i, guest]): HeadlessCase => ({
    kind: "headless", name: nameOf(i), directory: import.meta.dir, entry: `${import.meta.dir}/${nameOf(i)}.ts`, functions: guest.cases.map((name) => ({ name })), probes: [],
  }));
  const outcomes = await runner.run(cases);
  return verdicts.map((verdict, i): Verdict => {
    const [outcome, job, guest] = [outcomes.get(nameOf(i)), jobs[i], guests.get(i)];
    if (outcome === undefined || job === undefined || guest === undefined) return verdict;
    const shown = earlier.get(i);
    if (shown !== undefined) return shown;
    if (outcome.kind === "skipped") return { kind: "defect", class: "crash", stage: "native", detail: outcome.reason };
    // The process goes on after a trap, and what it does then is not a part of the run.
    const lines = outcome.observations.map((line) => (line.kind === "trap" ? `trap ${line.fn}` : formatObservation(line)));
    const end = lines.findIndex(isTrap);
    if (end < 0 && outcome.kind === "failed") {
      // The position in the batch is no part of the cause: a smaller program has another one.
      return { kind: "defect", class: "crash", stage: "native", detail: outcome.message.replaceAll(nameOf(i), "program") };
    }
    return compareRun(guest, end < 0 ? lines : lines.slice(0, end + 1), null, job, "native");
  });
}
