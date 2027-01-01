// The interpreter as a runner of the conformance suite: each case is compiled to MIR in the
// phase "built" and its functions are called in this process.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { FrontOutput } from "../lower/front.ts";
import { type InterpHost, Interpreter, MirTrap } from "../mir/interp.ts";
import { renderDiagnostic } from "../support/diag.ts";
import type { ConformanceCase, HeadlessCase } from "./cases.ts";
import { HeadlessPrograms } from "./headless.ts";
import { INIT, type Observation } from "./observation.ts";
import { type CaseOutcome, type CaseRunner, functionsFor, inProcessRunner } from "./runner.ts";

export interface InterpRunnerOptions {
  /** Statements, loop turns and calls of one function. */
  readonly stepLimit?: number;
}

export function interpRunner({ stepLimit = 20_000_000 }: InterpRunnerOptions = {}): CaseRunner {
  return {
    name: "interp",
    run(cases) {
      const entries = cases.flatMap((testCase) => (isCompiled(testCase) ? [testCase.entry] : []));
      // The cases of one run are directories of one suite. Created for the first case that needs it.
      let programs: HeadlessPrograms | null = null;
      const runner = inProcessRunner("interp", (testCase) => {
        if (!isCompiled(testCase)) return { kind: "skipped", reason: `the interp runner has no ${testCase.framework} dialect yet` };
        programs ??= new HeadlessPrograms(dirname(testCase.directory), entries);
        const { output, diagnostics } = programs.compile(testCase.entry);
        if (output !== null) return observeCase(testCase, output, stepLimit);
        const { sources } = programs;
        const reported = diagnostics.map((diagnostic) => renderDiagnostic(diagnostic, sources));
        return { kind: "failed", message: `the compiler rejects the case:\n${reported.join("\n\n")}`, observations: [] };
      });
      return runner.run(cases);
    },
  };
}

/** The core language. A case that runs in the frame loop of a framework needs its dialect. */
function isCompiled(testCase: ConformanceCase): boolean {
  return testCase.kind === "headless" && testCase.framework === undefined;
}

/** Calls the functions of a case as the harness of the guest does. A run that exceeds the step limit is a failure of the case. */
function observeCase(testCase: HeadlessCase, { mir, types }: FrontOutput, stepLimit: number): CaseOutcome {
  const observations: Observation[] = [];
  let running = INIT;
  const host: InterpHost = {
    log: (text) => void observations.push({ kind: "log", fn: running, text }),
    random: () => 0.5,
    now: () => 0,
  };
  const interp = new Interpreter(mir, types, host, {
    stepLimit,
    // The path is relative to the root of the application, which is the directory of the case.
    readBytes: (path) => readFileSync(resolve(testCase.directory, path)),
  });
  /** Whether the code ended without a trap. */
  const attempt = (run: () => void): boolean => {
    try {
      run();
      return true;
    } catch (error) {
      if (!(error instanceof MirTrap) || error.reason === "step-limit") throw error;
      observations.push({ kind: "trap", fn: running, message: `${error.reason}: ${error.message}` });
      return false;
    }
  };

  if (!attempt(() => interp.init())) return { kind: "observed", observations };
  for (const { name } of functionsFor("interp", testCase)) {
    running = name;
    const isComplete = attempt(() => void observations.push({ kind: "result", fn: name, text: interp.text(interp.callExport(name)) }));
    if (!isComplete) continue;
    for (const probe of testCase.probes) observations.push({ kind: "probe", fn: name, name: probe, text: interp.text(interp.readExport(probe)) });
  }
  return { kind: "observed", observations };
}
