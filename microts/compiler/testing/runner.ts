// The interface between the conformance suite and the three ways of running a case, and the
// subprocess handling the guest and native runners share.

import { availableParallelism } from "node:os";
import { type ForceSet, forceText } from "../driver/force.ts";
import { unreachable } from "../support/assert.ts";
import type { CaseFunction, CaseMarker, ConformanceCase, HeadlessCase } from "./cases.ts";
import { INIT, parseObservation } from "./observation.ts";
import type { Observation } from "./observation.ts";

/**
 * `interp` runs MIR of the phase "built", `interp-owned` MIR of the phase "owned". The order
 * is that of the comparison: the first runner that took part has the expected observations.
 */
export const RUNNER_NAMES = ["guest", "interp", "interp-owned", "native"] as const;
export type RunnerName = (typeof RUNNER_NAMES)[number];

/** One column of a report: a runner, and the forms its compilation was forced to. */
export type RunId = RunnerName | `${RunnerName} --force ${string}`;

export type CaseOutcome =
  /** The case ran to its end. A trap is an observation, not a failure. */
  | { readonly kind: "observed"; readonly observations: readonly Observation[] }
  /** The case could not be built or did not end; `observations` precede the failure. */
  | { readonly kind: "failed"; readonly message: string; readonly observations: readonly Observation[] }
  /** The runner does not support this kind of case. */
  | { readonly kind: "skipped"; readonly reason: string };

export interface CaseRunner {
  readonly name: RunnerName;
  /** The forms the compiler is forced to. Absent: the cases are compiled with its own choices. */
  readonly force?: ForceSet;
  /** One outcome per case, by case name. */
  run(cases: readonly ConformanceCase[]): Promise<ReadonlyMap<string, CaseOutcome>>;
}

export function runIdOf({ name, force }: CaseRunner): RunId {
  return force === undefined || force.size === 0 ? name : `${name} --force ${forceText(force)}`;
}

/** Why a case is not compiled with the forced forms of the runner. Null when it is. */
export function exemptionOf({ force = new Set() }: CaseRunner, testCase: ConformanceCase): string | null {
  const marker = testCase.kind === "headless" ? testCase.notForced : undefined;
  if (marker === undefined || force.size === 0) return null;
  if (marker.names === null) return `not forced: ${marker.reason}`;
  const exempt = new Set([...marker.names].filter((name) => force.has(name)));
  return exempt.size === 0 ? null : `not forced with ${forceText(exempt)}: ${marker.reason}`;
}

/** The functions a runner calls: the guest leaves out the native-only ones. */
export function functionsFor(runner: RunnerName, testCase: HeadlessCase): readonly CaseFunction[] {
  return runner === "guest" ? testCase.functions.filter((fn) => !skippedByGuest(fn.marker)) : testCase.functions;
}

function skippedByGuest(marker: CaseMarker | undefined): boolean {
  if (marker === undefined) return false;
  switch (marker.kind) {
    case "native-only":
      return true;
    case "differs":
      return false;
    default:
      return unreachable(marker, "marker");
  }
}

/**
 * A runner that handles each headless case in this process, such as the MIR interpreter. An
 * exception of `run` is the failure of that case.
 */
export function inProcessRunner(name: RunnerName, run: (testCase: HeadlessCase) => CaseOutcome | Promise<CaseOutcome>): CaseRunner {
  return {
    name,
    async run(cases) {
      const outcomes = new Map<string, CaseOutcome>();
      for (const testCase of cases) {
        outcomes.set(testCase.name, testCase.kind === "headless" ? await runGuarded(run, testCase) : skipView(name));
      }
      return outcomes;
    },
  };
}

async function runGuarded(run: (testCase: HeadlessCase) => CaseOutcome | Promise<CaseOutcome>, testCase: HeadlessCase): Promise<CaseOutcome> {
  try {
    return await run(testCase);
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? (error.stack ?? error.message) : String(error), observations: [] };
  }
}

export function skipView(runner: RunnerName): CaseOutcome {
  return { kind: "skipped", reason: `the ${runner} runner does not mount components yet` };
}

/** Whether the compiler has the language of the case: a case that runs in the frame loop of a framework needs its dialect. */
export function isCompiled(testCase: ConformanceCase): testCase is HeadlessCase {
  return testCase.kind === "headless" && testCase.framework === undefined;
}

export function skipDialect(runner: RunnerName, { framework }: HeadlessCase): CaseOutcome {
  return { kind: "skipped", reason: `the ${runner} runner has no ${framework} dialect yet` };
}

/**
 * The number of cases that run at a time: `MICROTS_TEST_JOBS` when it is a positive integer,
 * else four, and never more than the processors. A case of the guest and of native code is a
 * process of its own, so this bounds the processes one run starts.
 */
function caseJobs(): number {
  const requested = Number(process.env["MICROTS_TEST_JOBS"]);
  const jobs = Number.isInteger(requested) && requested > 0 ? requested : 4;
  return Math.max(1, Math.min(jobs, availableParallelism()));
}

/** Runs the cases on a bounded number of concurrent tasks; results keep the order of `cases`. */
export async function runConcurrently(
  cases: readonly ConformanceCase[],
  run: (testCase: ConformanceCase) => Promise<CaseOutcome>,
): Promise<ReadonlyMap<string, CaseOutcome>> {
  const outcomes = new Map<string, CaseOutcome>();
  const queue = cases.values();
  const worker = async (): Promise<void> => {
    for (const testCase of queue) outcomes.set(testCase.name, await run(testCase));
  };
  await Promise.all(Array.from({ length: caseJobs() }, worker));
  return new Map(cases.flatMap(({ name }) => {
    const outcome = outcomes.get(name);
    return outcome === undefined ? [] : [[name, outcome] as const];
  }));
}

export interface CaseProcess {
  readonly command: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Names of the functions the process calls, in order. */
  readonly functions: readonly string[];
}

/** Runs a process whose standard output is one observation per line. */
export async function observeProcess({ command, cwd, timeoutMs, functions }: CaseProcess): Promise<CaseOutcome> {
  const child = Bun.spawn([...command], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);

  const { observations, unparsed } = parseOutput(stdout);
  const failed = (message: string): CaseOutcome => ({ kind: "failed", message, observations });
  const pending = firstUnfinished(observations, functions);
  const where = pending === undefined ? "after the last function" : `in ${pending}`;
  if (timedOut) return failed(`no end after ${timeoutMs} ms, ${where}`);
  if (child.exitCode !== 0) {
    const status = child.signalCode === null ? `exit code ${child.exitCode}` : `signal ${child.signalCode}`;
    return failed(stderr.trim() === "" ? `the process ended with ${status} ${where}` : stderr.trim());
  }
  if (unparsed !== undefined) return failed(`unexpected output line: ${unparsed}`);
  if (pending !== undefined) return failed(`the process ended ${where}`);
  return { kind: "observed", observations };
}

function parseOutput(stdout: string): { readonly observations: readonly Observation[]; readonly unparsed: string | undefined } {
  const observations: Observation[] = [];
  const lines = stdout.split("\n");
  // Text after the last line break is empty, or a line cut short by the end of the process.
  const tail = lines.pop();
  for (const line of lines) {
    const observation = parseObservation(line);
    if (observation === undefined) return { observations, unparsed: line };
    observations.push(observation);
  }
  return { observations, unparsed: tail === "" ? undefined : tail };
}

/** The function that was running when the observations stopped. */
function firstUnfinished(observations: readonly Observation[], functions: readonly string[]): string | undefined {
  const ended = new Set<string>();
  for (const o of observations) if (o.kind === "result" || o.kind === "trap") ended.add(o.fn);
  return ended.has(INIT) ? undefined : functions.find((fn) => !ended.has(fn));
}
