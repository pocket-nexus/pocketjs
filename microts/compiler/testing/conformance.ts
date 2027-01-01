// Runs the cases of a suite on several runners and compares what they observed.
//
//   bun microts/compiler/testing/conformance.ts <suite directory> [--runner guest,interp] [--case name]

import { statSync } from "node:fs";
import { parseArgs } from "node:util";
import { unreachable } from "../support/assert.ts";
import { discoverSuite } from "./cases.ts";
import type { CaseFunction, CaseProblem, ConformanceCase } from "./cases.ts";
import { guestRunner } from "./guest.ts";
import { interpRunner } from "./interp.ts";
import { comparableText, formatObservation, INIT } from "./observation.ts";
import type { Observation } from "./observation.ts";
import type { CaseOutcome, CaseRunner, RunnerName } from "./runner.ts";

export interface DiffLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

/** A case function for which two runners made different observations. */
export interface Mismatch {
  readonly fn: string;
  /** The runner whose observations are the expected ones. */
  readonly expected: RunnerName;
  readonly actual: RunnerName;
  /** `removed` lines come from `expected`, `added` lines from `actual`. */
  readonly diff: readonly DiffLine[];
}

export interface CaseReport {
  readonly name: string;
  /** `pending`: the case is in the pending list, and the compiler did not compile it. */
  readonly status: "passed" | "failed" | "skipped" | "pending";
  /** By runner, in the order the runners were given. Empty for a malformed case. */
  readonly outcomes: ReadonlyMap<RunnerName, CaseOutcome>;
  readonly mismatches: readonly Mismatch[];
  /** Runners that could not run the case, and format errors of the case. */
  readonly failures: readonly string[];
  /** The reason from the pending list. */
  readonly pending?: string;
}

export interface SuiteReport {
  readonly suite: string;
  readonly runners: readonly RunnerName[];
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
 * same lines. The expected lines are those of the guest, else of the interpreter.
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

  const results = new Map<RunnerName, ReadonlyMap<string, CaseOutcome>>();
  for (const runner of runners) results.set(runner.name, await runAll(runner, cases));

  const reports = [
    ...cases.map((testCase) => {
      const outcomes = new Map<RunnerName, CaseOutcome>();
      for (const [runner, byCase] of results) {
        outcomes.set(runner, byCase.get(testCase.name) ?? { kind: "failed", message: "the runner gave no outcome", observations: [] });
      }
      return compareCase(testCase, outcomes);
    }),
    ...problems.map(problemReport),
    ...unknown.map((name) => problemReport({ name, message: `the suite has no case "${name}"` })),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    suite: suite.name,
    runners: runners.map(({ name }) => name),
    cases: reports,
    ok: reports.length > 0 && reports.every(({ status }) => status !== "failed"),
  };
}

/** A runner that throws fails every case and leaves the results of the other runners. */
async function runAll(runner: CaseRunner, cases: readonly ConformanceCase[]): Promise<ReadonlyMap<string, CaseOutcome>> {
  try {
    return await runner.run(cases);
  } catch (error) {
    const message = `the runner stopped: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    return new Map(cases.map(({ name }) => [name, { kind: "failed", message, observations: [] }]));
  }
}

function problemReport({ name, message }: CaseProblem): CaseReport {
  return { name, status: "failed", outcomes: new Map(), mismatches: [], failures: [message] };
}

export function compareCase(testCase: ConformanceCase, outcomes: ReadonlyMap<RunnerName, CaseOutcome>): CaseReport {
  const observed = new Map<RunnerName, readonly Observation[]>();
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
  const mismatches = [{ name: INIT }, ...functions].flatMap((fn) => compareFunction(fn, observed));
  const failed = failures.length > 0 || mismatches.length > 0;
  const status = failed ? "failed" : failedAsListed ? "pending" : observed.size > 0 ? "passed" : "skipped";
  return { name: testCase.name, status, outcomes, mismatches, failures, ...(pending === undefined ? {} : { pending }) };
}

function compareFunction(fn: CaseFunction, observed: ReadonlyMap<RunnerName, readonly Observation[]>): readonly Mismatch[] {
  const compared = (["guest", "interp", "native"] as const).flatMap((runner) => {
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

const USAGE = "usage: bun microts/compiler/testing/conformance.ts <suite directory> [--runner guest,interp,native] [--case name]...\n";

/** Runs the command line and returns the exit code. */
export async function main(args: readonly string[]): Promise<number> {
  const usage = (message: string): number => {
    process.stderr.write(`${message}\n${USAGE}`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { runner: { type: "string", default: "guest" }, case: { type: "string", multiple: true } },
    });
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }
  const [directory, ...extra] = parsed.positionals;
  if (directory === undefined || extra.length > 0) return usage("one suite directory is required");
  if (statSync(directory, { throwIfNoEntry: false })?.isDirectory() !== true) return usage(`${directory} is not a directory`);
  const runners: CaseRunner[] = [];
  for (const name of new Set(parsed.values.runner.split(","))) {
    switch (name) {
      case "guest":
        runners.push(guestRunner());
        break;
      case "interp":
        runners.push(interpRunner());
        break;
      case "native":
        return usage(`the ${name} runner needs the compiler pipeline, which is not connected to this command yet`);
      default:
        return usage(`unknown runner "${name}"`);
    }
  }
  const cases = parsed.values.case;
  const report = await runSuite(directory, runners, cases === undefined ? {} : { cases });
  // One runner has nothing to be compared with, so its observations are the output.
  process.stdout.write(formatReport(report, { observations: runners.length === 1 }));
  return report.ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
