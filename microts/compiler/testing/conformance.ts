// Runs the cases of a suite on several runners and compares what they observed. The command
// line is conformance-cli.ts:
//
//   bun microts/compiler/testing/conformance.ts [suite directory] [--runner guest,interp] [--case name]
//     [--force numbers.f64,state.scope] [--force-random seed count]
//   bun microts/compiler/testing/conformance.ts dump [suite directory] --phase owned --out directory

import { unreachable } from "../support/assert.ts";
import { discoverSuite } from "./cases.ts";
import type { CaseFunction, CaseProblem, ConformanceCase } from "./cases.ts";
import { comparableText, formatObservation, INIT } from "./observation.ts";
import type { Observation } from "./observation.ts";
import { exemptionOf, RUNNER_NAMES, runIdOf } from "./runner.ts";
import type { CaseOutcome, CaseRunner, RunId } from "./runner.ts";

export interface DiffLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

/** A case function for which two runners made different observations. */
export interface Mismatch {
  readonly fn: string;
  /** The runner whose observations are the expected ones. */
  readonly expected: RunId;
  readonly actual: RunId;
  /** `removed` lines come from `expected`, `added` lines from `actual`. */
  readonly diff: readonly DiffLine[];
}

export interface CaseReport {
  readonly name: string;
  /** `pending`: the case is in the pending list, and the compiler did not compile it. */
  readonly status: "passed" | "failed" | "skipped" | "pending";
  /** By runner, in the order the runners were given. Empty for a malformed case. */
  readonly outcomes: ReadonlyMap<RunId, CaseOutcome>;
  readonly mismatches: readonly Mismatch[];
  /** Runners that could not run the case, and format errors of the case. */
  readonly failures: readonly string[];
  /** The reason from the pending list. */
  readonly pending?: string;
}

export interface SuiteReport {
  readonly suite: string;
  readonly runners: readonly RunId[];
  readonly cases: readonly CaseReport[];
  /** The suite has a case, and no case failed. */
  readonly ok: boolean;
}

export interface SuiteOptions {
  /** Run the named cases only. An unknown name is a failed case. */
  readonly cases?: readonly string[];
}

/**
 * A case passes when no runner failed and, for each function, every runner observed the
 * same lines. The expected lines are those of the guest, else of the interpreter. A runner
 * with forced forms is one more runner; the marker of a case can exempt the case from it.
 *
 * A case of the pending list must fail on the interpreter and on the native runner. One that
 * runs there fails the suite until it is taken off the list.
 */
export async function runSuite(suiteDirectory: string, runners: readonly CaseRunner[], options: SuiteOptions = {}): Promise<SuiteReport> {
  const suite = discoverSuite(suiteDirectory);
  const selected = options.cases;
  const wanted = ({ name }: { readonly name: string }): boolean => selected === undefined || selected.includes(name);
  const cases = suite.cases.filter(wanted);
  const problems = suite.problems.filter(wanted);
  const known = new Set([...cases, ...problems].map(({ name }) => name));
  const unknown = (selected ?? []).filter((name) => !known.has(name));

  const results = new Map<RunId, ReadonlyMap<string, CaseOutcome>>();
  for (const runner of runners) results.set(runIdOf(runner), await runAll(runner, cases));
  const order = comparisonOrder(runners);

  const reports = [
    ...cases.map((testCase) => {
      const outcomes = new Map<RunId, CaseOutcome>();
      for (const [runner, byCase] of results) {
        outcomes.set(runner, byCase.get(testCase.name) ?? { kind: "failed", message: "the runner gave no outcome", observations: [] });
      }
      return compareCase(testCase, outcomes, order);
    }),
    ...problems.map(problemReport),
    ...unknown.map((name) => problemReport({ name, message: `the suite has no case "${name}"` })),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    suite: suite.name,
    runners: runners.map(runIdOf),
    cases: reports,
    ok: reports.length > 0 && reports.every(({ status }) => status !== "failed"),
  };
}

/** The order of RUNNER_NAMES. Of one runner, the run without forced forms comes first. */
function comparisonOrder(runners: readonly CaseRunner[]): readonly RunId[] {
  return RUNNER_NAMES.flatMap((name) => {
    const runs = runners.filter((runner) => runner.name === name).map(runIdOf);
    return [...runs.filter((run) => run === name), ...runs.filter((run) => run !== name)];
  });
}

/** A runner that throws fails every case and leaves the results of the other runners. */
async function runAll(runner: CaseRunner, cases: readonly ConformanceCase[]): Promise<ReadonlyMap<string, CaseOutcome>> {
  const outcomes = new Map<string, CaseOutcome>();
  const run = cases.filter((testCase) => {
    const reason = exemptionOf(runner, testCase);
    if (reason !== null) outcomes.set(testCase.name, { kind: "skipped", reason });
    return reason === null;
  });
  try {
    for (const [name, outcome] of await runner.run(run)) outcomes.set(name, outcome);
  } catch (error) {
    const message = `the runner stopped: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    for (const { name } of run) outcomes.set(name, { kind: "failed", message, observations: [] });
  }
  return outcomes;
}

function problemReport({ name, message }: CaseProblem): CaseReport {
  return { name, status: "failed", outcomes: new Map(), mismatches: [], failures: [message] };
}

function compareCase(testCase: ConformanceCase, outcomes: ReadonlyMap<RunId, CaseOutcome>, order: readonly RunId[]): CaseReport {
  const observed = new Map<RunId, readonly Observation[]>();
  const failures: string[] = [];
  const { pending } = testCase;
  let failedAsListed = false;
  for (const [runner, outcome] of outcomes) {
    const listed = pending !== undefined && runner !== "guest";
    switch (outcome.kind) {
      case "observed":
        observed.set(runner, outcome.observations);
        if (listed) failures.push(`${runner}: the case runs, so it must be removed from the pending list`);
        break;
      case "failed":
        if (listed) failedAsListed = true;
        else failures.push(`${runner}: ${outcome.message}`);
        break;
      case "skipped":
        break;
      default:
        return unreachable(outcome, "outcome");
    }
  }
  const functions = testCase.kind === "headless" ? testCase.functions : [];
  const mismatches = [{ name: INIT }, ...functions].flatMap((fn) => compareFunction(fn, observed, order));
  const failed = failures.length > 0 || mismatches.length > 0;
  const status = failed ? "failed" : failedAsListed ? "pending" : observed.size > 0 ? "passed" : "skipped";
  return { name: testCase.name, status, outcomes, mismatches, failures, ...(pending === undefined ? {} : { pending }) };
}

function compareFunction(fn: CaseFunction, observed: ReadonlyMap<RunId, readonly Observation[]>, order: readonly RunId[]): readonly Mismatch[] {
  const compared = order.flatMap((runner) => {
    const observations = observed.get(runner);
    // Both markers take the function out of the comparison with the guest.
    if (observations === undefined || (runner === "guest" && fn.marker !== undefined)) return [];
    return [{ runner, lines: observations.filter((o) => o.fn === fn.name) }];
  });
  const [expected, ...others] = compared;
  if (expected === undefined) return [];
  return others.flatMap((actual) => {
    const diff = diffObservations(expected.lines, actual.lines);
    return diff.every(({ kind }) => kind === "same") ? [] : [{ fn: fn.name, expected: expected.runner, actual: actual.runner, diff }];
  });
}

/** The largest table of the line diff, in cells. Its memory is four bytes per cell. */
const MAX_DIFF_CELLS = 4_000_000;

/** A line diff. Trap messages are shown and not compared. */
export function diffObservations(expected: readonly Observation[], actual: readonly Observation[]): readonly DiffLine[] {
  const same = (i: number, j: number): boolean => {
    const left = expected[i];
    const right = actual[j];
    return left !== undefined && right !== undefined && comparableText(left) === comparableText(right);
  };
  const line = (kind: DiffLine["kind"]) => (o: Observation): DiffLine => ({ kind, text: formatObservation(o) });
  let head = 0;
  while (same(head, head)) head++;
  let tail = 0;
  const shorter = Math.min(expected.length, actual.length);
  while (tail < shorter - head && same(expected.length - 1 - tail, actual.length - 1 - tail)) tail++;
  const removed = expected.slice(head, expected.length - tail);
  const added = actual.slice(head, actual.length - tail);
  const middle = removed.length * added.length <= MAX_DIFF_CELLS
    ? diffBySubsequence(removed, added)
    : [...removed.map(line("removed")), ...added.map(line("added"))];
  return [...expected.slice(0, head).map(line("same")), ...middle, ...expected.slice(expected.length - tail).map(line("same"))];
}

/** A line diff by longest common subsequence. */
function diffBySubsequence(expected: readonly Observation[], actual: readonly Observation[]): readonly DiffLine[] {
  const a = expected.map(comparableText);
  const b = actual.map(comparableText);
  // Row i, column j: the length of the longest common subsequence of a[i..] and b[j..].
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number): number => common[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (;;) {
    const left = expected[i];
    const right = actual[j];
    if (left !== undefined && right !== undefined && a[i] === b[j]) {
      diff.push({ kind: "same", text: formatObservation(left) });
      i++;
      j++;
    } else if (left !== undefined && (right === undefined || at(i + 1, j) >= at(i, j + 1))) {
      diff.push({ kind: "removed", text: formatObservation(left) });
      i++;
    } else if (right !== undefined) {
      diff.push({ kind: "added", text: formatObservation(right) });
      j++;
    } else {
      return diff;
    }
  }
}

export interface FormatOptions {
  /** Also print every observation of every runner. */
  readonly observations?: boolean;
}

export function formatReport(report: SuiteReport, options: FormatOptions = {}): string {
  const lines: string[] = [];
  const count = { passed: 0, failed: 0, skipped: 0, pending: 0 };
  for (const testCase of report.cases) {
    count[testCase.status]++;
    lines.push(`${testCase.status} ${testCase.name}`);
    if (testCase.status === "pending" && testCase.pending !== undefined) lines.push(indent(testCase.pending, "  "));
    for (const failure of testCase.failures) lines.push(indent(failure, "  "));
    for (const { fn, expected, actual, diff } of testCase.mismatches) {
      lines.push(`  ${fn}: - ${expected}, + ${actual}`);
      for (const { kind, text } of diff) lines.push(`    ${DIFF_SIGN[kind]} ${text}`);
    }
    for (const [runner, outcome] of testCase.outcomes) {
      if (outcome.kind === "skipped") lines.push(`  ${runner}: ${outcome.reason}`);
      else if (options.observations) for (const o of outcome.observations) lines.push(`  ${runner} | ${formatObservation(o)}`);
    }
  }
  const pending = count.pending === 0 ? "" : `, ${count.pending} pending`;
  lines.push(`${report.suite} on ${report.runners.join(", ")}: ${count.passed} passed, ${count.failed} failed, ${count.skipped} skipped${pending}`);
  return `${lines.join("\n")}\n`;
}

const DIFF_SIGN = { same: " ", removed: "-", added: "+" } as const satisfies Record<DiffLine["kind"], string>;

function indent(text: string, by: string): string {
  return text.split("\n").map((line) => by + line).join("\n");
}

// The command line imports this module, so it is loaded when this file is the program.
if (import.meta.main) process.exitCode = await (await import("./conformance-cli.ts")).main(process.argv.slice(2));
