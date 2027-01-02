// The interpreter as a runner of the conformance suite: each case is compiled to MIR of one
// phase and its functions are called in this process. In the phase "built" the interpreter
// also compares each read with what JavaScript has there, and in the phase "owned" it checks
// the ownership rules.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ForceSet } from "../driver/force.ts";
import { STAGE_OF_PHASE } from "../driver/stages-mir.ts";
import { type InterpHost, Interpreter, MirTrap } from "../mir/interp.ts";
import type { MirPhase, MirProgram } from "../mir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { HeadlessCase } from "./cases.ts";
import { failureOf, HeadlessPrograms } from "./headless.ts";
import { INIT, type Observation } from "./observation.ts";
import { type CaseOutcome, type CaseRunner, functionsFor, inProcessRunner, isCompiled, type RunnerName, skipDialect } from "./runner.ts";

export interface InterpRunnerOptions {
  /** The phase of the program that runs. Default: "built". */
  readonly phase?: keyof typeof NAME_OF_PHASE;
  /** Statements, loop turns and calls of one function. */
  readonly stepLimit?: number;
  readonly force?: ForceSet;
}

const NAME_OF_PHASE = { built: "interp", owned: "interp-owned" } as const satisfies Partial<Record<MirPhase, RunnerName>>;

export function interpRunner({ phase = "built", stepLimit = 20_000_000, force = new Set() }: InterpRunnerOptions = {}): CaseRunner {
  const name = NAME_OF_PHASE[phase];
  return {
    name,
    force,
    run(cases) {
      const entries = cases.flatMap((testCase) => (isCompiled(testCase) ? [testCase.entry] : []));
      // The cases of one run are directories of one suite. Created for the first case that needs it.
      let programs: HeadlessPrograms | null = null;
      const runner = inProcessRunner(name, (testCase) => {
        if (!isCompiled(testCase)) return skipDialect(name, testCase);
        programs ??= new HeadlessPrograms(dirname(testCase.directory), entries);
        const compilation = programs.compile(testCase.entry, { force, stopAfter: STAGE_OF_PHASE[phase], identityNotes: phase === "built" });
        const { mir, types } = compilation.products;
        if (mir !== undefined && types !== undefined) return observeCase(testCase, { mir, types }, stepLimit);
        return { kind: "failed", message: failureOf(compilation) ?? bug("a compilation without MIR has a reason"), observations: [] };
      });
      return runner.run(cases);
    },
  };
}

interface CompiledCase {
  readonly mir: MirProgram;
  readonly types: TypeInterner;
}

/** Calls the functions of a case as the harness of the guest does. A run that exceeds the step limit is a failure of the case. */
function observeCase(testCase: HeadlessCase, { mir, types }: CompiledCase, stepLimit: number): CaseOutcome {
  const observations: Observation[] = [];
  let running = INIT;
  const host: InterpHost = {
    log: (text) => void observations.push({ kind: "log", fn: running, text }),
    random: () => 0.5,
    now: () => 0,
  };
  const interp = new Interpreter(mir, types, host, {
    stepLimit,
    checkIdentity: mir.phase === "built",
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
