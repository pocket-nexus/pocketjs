// The command line of the conformance suite.

import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ForceSet } from "../driver/force.ts";
import { unreachable } from "../support/assert.ts";
import { formatReport, runSuite } from "./conformance.ts";
import { dumpSuite, isDumpPhase } from "./dump.ts";
import { FORCE_USAGE, type ForceArgs, ForceArgsError, takeForceArgs } from "./force-args.ts";
import { guestRunner } from "./guest.ts";
import { interpRunner } from "./interp.ts";
import { nativeCorpusRunner } from "./native-corpus.ts";
import { type CaseRunner, RUNNER_NAMES, type RunnerName } from "./runner.ts";

const USAGE = `usage:
  bun microts/compiler/testing/conformance.ts [suite directory] [--runner ${RUNNER_NAMES.join(",")}] [--case name]...
      [--force names]... [--force-random seed count]
  bun microts/compiler/testing/conformance.ts dump [suite directory] --phase built|owned --out directory [--case name]...
      [--force names]

The default suite is tests/microts/conformance/core, and the default runner is guest. A case is a
directory of the suite. The runners are compared with the first one in the order above.
${FORCE_USAGE}`;
const CORE = fileURLToPath(new URL("../../../tests/microts/conformance/core", import.meta.url));

/** A mistake in the arguments. */
class UsageError extends Error {}

/** Runs the command line and returns the exit code: 1 when a case fails, 2 for wrong arguments. */
export async function main(args: readonly string[]): Promise<number> {
  try {
    return args[0] === "dump" ? dump(args.slice(1)) : await compare(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n${USAGE}`);
    return 2;
  }
}

async function compare(given: readonly string[]): Promise<number> {
  const { sets, rest: args } = forceArgs(given);
  const { values, positionals } = parsed(() =>
    parseArgs({ args: [...args], allowPositionals: true, options: { runner: { type: "string", default: "guest" }, case: { type: "string", multiple: true } } }),
  );
  const directory = suiteOf(positionals);
  const names = [...new Set(values.runner.split(","))].map((name) => RUNNER_NAMES.find((known) => known === name) ?? refuse(`unknown runner "${name}"`));
  if (sets.length > 0 && names.every((name) => name === "guest")) refuse("--force needs a runner of the compiler: the guest compiles nothing");
  const runners = names.flatMap((name) => [runnerOf(name, new Set()), ...(name === "guest" ? [] : sets.map((force) => runnerOf(name, force)))]);
  const report = await runSuite(directory, runners, values.case === undefined ? {} : { cases: values.case });
  // One runner has nothing to be compared with, so its observations are the output.
  process.stdout.write(formatReport(report, { observations: runners.length === 1 }));
  return report.ok ? 0 : 1;
}

/** Cases that stop before the phase are listed. They are no failure of the command: the other files are complete. */
function dump(given: readonly string[]): number {
  const { sets: [force, ...more], rest: args } = forceArgs(given);
  if (more.length > 0) return refuse("dump takes one set of forced forms: each case has one file");
  const { values, positionals } = parsed(() =>
    parseArgs({ args: [...args], allowPositionals: true, options: { phase: { type: "string" }, out: { type: "string" }, case: { type: "string", multiple: true } } }),
  );
  const directory = suiteOf(positionals);
  const { phase, out, case: cases } = values;
  if (phase === undefined || !isDumpPhase(phase)) return refuse(`--phase is "built" or "owned"${phase === undefined ? "" : `, not "${phase}"`}`);
  if (out === undefined) return refuse("--out names the directory of the files");
  const dumped = dumpSuite(directory, { phase, out, ...(cases === undefined ? {} : { cases }), ...(force === undefined ? {} : { force }) });
  for (const name of cases ?? []) if (!dumped.some((one) => one.name === name)) refuse(`the suite has no case "${name}" of the core language`);
  const stopped = dumped.filter(({ failure }) => failure !== null);
  for (const { name, failure } of stopped) process.stdout.write(`${name}: ${failure}\n\n`);
  process.stdout.write(`${dumped.length - stopped.length} of ${dumped.length} cases reach the phase "${phase}"\n`);
  return 0;
}

function forceArgs(args: readonly string[]): ForceArgs {
  try {
    return takeForceArgs(args);
  } catch (error) {
    if (error instanceof ForceArgsError) return refuse(error.message);
    throw error;
  }
}

function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
}

function suiteOf([directory = CORE, ...extra]: readonly string[]): string {
  if (extra.length > 0) return refuse("one suite directory is expected");
  if (statSync(directory, { throwIfNoEntry: false })?.isDirectory() !== true) return refuse(`${directory} is not a directory`);
  return directory;
}

function runnerOf(name: RunnerName, force: ForceSet): CaseRunner {
  switch (name) {
    case "guest":
      return guestRunner();
    case "interp":
      return interpRunner({ force });
    case "interp-owned":
      return interpRunner({ phase: "owned", force });
    case "native":
      return nativeCorpusRunner({ force });
    default:
      return unreachable(name, "runner");
  }
}

function refuse(message: string): never {
  throw new UsageError(message);
}
