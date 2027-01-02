// The native stage: the programs of a batch on which all earlier stages agree are emitted
// into one Cargo project, built once and run one after another. A program whose runs are not
// compared is built too and not run: rustc has to accept what the compiler makes of it.

import type { ForceSet } from "../../driver/force.ts";
import { caseUnit } from "../case-unit.ts";
import type { HeadlessCase } from "../cases.ts";
import { type NativeCaseUnit, type NativeCompilation, nativeRunner } from "../native.ts";
import { comparableText } from "../observation.ts";
import type { CaseOutcome } from "../runner.ts";
import { Batch } from "./batch.ts";
import { describeError } from "./crash.ts";
import { type GuestOutcome, runGuest } from "./guest-script.ts";
import type { Job } from "./job.ts";
import type { Judge } from "./judge.ts";
import { compareRun, DEEP, isSound, noEnd, type Verdict, withForced } from "./oracle.ts";
import { template } from "./report.ts";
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

  /** Throws a BuildError when the machine cannot build any program. */
  async *run(jobs: readonly Job[], timeoutMs?: number): AsyncGenerator<Verdict> {
    yield* await judgeNative(jobs, await this.judge.all(jobs, timeoutMs, this.force), this.force, this.judge.options.seeded ?? null);
  }
}

/** Cargo, rustc or the runtime crate fails for every program, so a failed build says nothing about one. */
export class BuildError extends Error {
  override readonly name = "BuildError";
}

/** Builds the runtime crate with a program that has no code of the compiler. */
async function checkBuild(): Promise<void> {
  const name = "fuzz_probe";
  const { outcomes } = await buildOnce([name], () => [], () => ({ kind: "unit", unit: { name, rustModule: "", entries: [] } }), RUN_MS);
  const outcome = outcomes.get(name);
  if (outcome?.kind !== "observed") throw new BuildError(`no program can be built on this machine: ${outcome?.kind === "failed" ? outcome.message : "the probe did not run"}`);
}

/**
 * `verdicts`: those of the judge, which the result repeats for programs that have no native
 * run. The judge has taken the other programs through the emitter, so it ends here too. Each
 * program is built with the choices of the compiler and once for each set of forced forms.
 * `runMs`: the limit for the run of one program. Throws a BuildError when the machine cannot build.
 */
export async function judgeNative(jobs: readonly Job[], verdicts: readonly Verdict[], sets: readonly ForceSet[] = [], seeded: Seeded | null = null, runMs = RUN_MS): Promise<readonly Verdict[]> {
  const batch = new Batch(jobs.map(({ source }) => source));
  let judged = await judgeBuild(batch, jobs, verdicts, new Set(), seeded, runMs);
  for (const force of sets) {
    const forced = await judgeBuild(batch, jobs, judged, force, seeded, runMs);
    judged = judged.map((plain, i) => {
      const verdict = forced[i];
      // A program with a defect was not built again, and keeps its verdict.
      return !isSound(plain) || verdict === undefined ? plain : withForced(plain, verdict, force);
    });
  }
  return judged;
}

type GuestRun = Extract<GuestOutcome, { readonly kind: "observed" }>;

/** Limit for the run of one program of a fuzzing run. */
const RUN_MS = 20_000;
/** Nested calls of the guest from which on native code can need more stack than the harness gives a program. */
const DEEP_CALLS = 50;
/** What the runtime crate says when the stack is used up. */
const STACK_TRAP = "recursion limit";

const nameOf = (i: number): string => `fuzz_${i}`;
const indexOf = (name: string): number => Number(name.slice("fuzz_".length));

async function judgeBuild(batch: Batch, jobs: readonly Job[], verdicts: readonly Verdict[], force: ForceSet, seeded: Seeded | null, runMs: number): Promise<readonly Verdict[]> {
  /** The runs on the guest of the programs that are built. Null: the runs are not compared. */
  const guests = new Map<number, GuestRun | null>();
  for (const [i, job] of jobs.entries()) {
    const verdict = verdicts[i];
    // The program of a case calls its functions for the text of their results.
    if (!isSound(verdict) || (verdict.kind === "excluded" && verdict.reason === "no text")) continue;
    const guest = verdict.kind === "equal" ? runGuest(job) : null;
    guests.set(i, guest?.kind === "observed" ? guest : null);
  }
  /** The defects that a stage before the emitter shows here. The judge saw none, so it compiled another way. */
  const earlier = new Map<number, Verdict>();
  const compile = (name: string, functions: readonly string[]): NativeCompilation => {
    const i = indexOf(name);
    const failed = (stage: Stage, error: unknown): NativeCompilation => {
      const crash = describeError(error);
      earlier.set(i, { kind: "defect", class: "crash", stage, ...crash });
      return { kind: "failed", message: crash.detail };
    };
    const compiled = batch.compile(i, force);
    if (compiled.kind !== "accepted") return failed("built", compiled.kind === "crashed" ? compiled.error : "the program is not accepted again");
    try {
      toOwned(compiled.built);
    } catch (error) {
      return failed("owned", error);
    }
    const isRun = guests.get(i) !== null;
    const unit = caseUnit(compiled.built.unit, compiled.built.session, { name, functions: isRun ? functions : (jobs[i]?.cases ?? []), probes: [] });
    if (!isRun) return { kind: "unit", unit: withoutRun(unit) };
    const isSeeded = seededKind(seeded, "native", jobs[i]?.source ?? "") === "different";
    return { kind: "unit", unit: isSeeded ? { ...unit, entries: unit.entries.map(({ fn }) => ({ fn, call: '"seeded"' })) } : unit };
  };
  // The program calls the functions the guest has called, so it ends with the one that traps there.
  const functionsOf = (name: string): readonly string[] => guests.get(indexOf(name))?.cases ?? [];
  const outcomes = await build([...guests.keys()].map(nameOf), functionsOf, compile, runMs);
  return verdicts.map((verdict, i): Verdict => {
    const [outcome, guest] = [outcomes.get(nameOf(i)), guests.get(i)];
    if (outcome === undefined || guest === undefined) return verdict;
    return earlier.get(i) ?? verdictOf(outcome, guest, verdict, nameOf(i), runMs);
  });
}

/** `found`: the verdict of the judge. `guest`: null for a program that is not run. */
function verdictOf(outcome: CaseOutcome, guest: GuestRun | null, found: Verdict, name: string, runMs: number): Verdict {
  if (outcome.kind === "skipped") return { kind: "defect", class: "crash", stage: "native", detail: outcome.reason };
  // The position in the batch is no part of the cause: a smaller program has another one.
  const message = outcome.kind === "failed" ? outcome.message.replaceAll(name, "program") : null;
  const crash = (): Verdict => ({ kind: "defect", class: "crash", stage: "native", detail: message ?? "", cause: failureIn(message ?? "") });
  if (guest === null) return message === null ? found : crash();
  // The process goes on after a trap, and what it does then is not a part of the run.
  const { observations } = outcome;
  const end = observations.findIndex(({ kind }) => kind === "trap");
  const trap = observations[end];
  if (trap === undefined && message !== null) return message.startsWith(`no end after ${runMs} ms`) ? noEnd("native", message) : crash();
  const reason = trap?.kind === "trap" ? trap.message : null;
  if (reason === STACK_TRAP && guest.depth > DEEP_CALLS) return { kind: "excluded", reason: DEEP };
  const lines = observations.slice(0, end < 0 ? undefined : end + 1).map(comparableText);
  return compareRun(guest, lines, reason, "native");
}

/** The first line of a failure: an error of rustc without the names in it, or how the process ended. */
const failureIn = (message: string): string => template(message.split("\n")[0] ?? "");

/** The message of a program that did nothing. Null: it ran. */
const messageOf = (outcome: CaseOutcome | undefined): string | null => (outcome?.kind === "failed" && outcome.observations.length === 0 ? outcome.message : null);

/** The program of a unit with its calls behind a test that fails, which rustc does not know. */
function withoutRun({ entries, setup = "()", ...unit }: NativeCaseUnit): NativeCaseUnit {
  const calls = entries.map(({ call }) => `let _ = microts::canon::to_string(&(${call}));`).join(" ");
  return { ...unit, entries: [], setup: `if std::hint::black_box(false) { let mut app = { ${setup} }; let state = &mut app; ${calls} }` };
}

type Compile = (name: string, functions: readonly string[]) => NativeCompilation;
type Outcomes = ReadonlyMap<string, CaseOutcome>;

/**
 * Builds the programs, and runs the functions of each. An error that rustc finds in the
 * module of a program fails that program. Any other error fails all of them with one text:
 * the machine cannot build, or one program breaks the build in a way that names no module.
 * That program is found in the halves.
 */
async function build(names: readonly string[], functionsOf: (name: string) => readonly string[], compile: Compile, runMs: number): Promise<Outcomes> {
  const { outcomes, emitted } = await buildOnce(names, functionsOf, compile, runMs);
  const messages = new Set(emitted.map((name) => messageOf(outcomes.get(name))));
  if (messages.size !== 1 || messages.has(null)) return outcomes;
  await checkBuild();
  if (emitted.length === 1) return outcomes;
  const middle = emitted.length >> 1;
  return new Map([...outcomes, ...(await build(emitted.slice(0, middle), functionsOf, compile, runMs)), ...(await build(emitted.slice(middle), functionsOf, compile, runMs))]);
}

/** `emitted`: the programs that the emitter took, which are those of the Cargo project. */
async function buildOnce(names: readonly string[], functionsOf: (name: string) => readonly string[], compile: Compile, runMs: number): Promise<{ readonly outcomes: Outcomes; readonly emitted: readonly string[] }> {
  const emitted = new Set<string>();
  const runner = nativeRunner({
    suite: "fuzz",
    timeoutMs: runMs,
    compile({ name, functions }) {
      const compiled = compile(name, functions.map((fn) => fn.name));
      if (compiled.kind === "unit") emitted.add(name);
      return compiled;
    },
  });
  const outcomes = await runner.run(
    names.map((name): HeadlessCase => ({
      kind: "headless", name, directory: import.meta.dir, entry: `${import.meta.dir}/${name}.ts`, functions: functionsOf(name).map((fn) => ({ name: fn })), probes: [],
    })),
  );
  return { outcomes, emitted: [...emitted] };
}
