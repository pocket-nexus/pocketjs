// The native runner over the compiler: each case goes through the pipeline up to owned MIR,
// and the emit stage writes the unit the Cargo project of the suite contains.

import { basename, dirname } from "node:path";
import type { ForceSet } from "../driver/force.ts";
import { STAGE_OF_PHASE } from "../driver/stages-mir.ts";
import { bug } from "../support/assert.ts";
import { caseUnit } from "./case-unit.ts";
import type { HeadlessCase } from "./cases.ts";
import { failureOf, HeadlessPrograms } from "./headless.ts";
import { type NativeCompilation, type NativeOptions, nativeRunner } from "./native.ts";
import { type CaseOutcome, type CaseRunner, functionsFor, isCompiled, skipDialect } from "./runner.ts";

export interface NativeCorpusOptions extends Partial<Omit<NativeOptions, "compile">> {
  readonly force?: ForceSet;
}

/** `options.suite` defaults to the name of the directory that contains the cases. */
export function nativeCorpusRunner({ force = new Set(), ...options }: NativeCorpusOptions = {}): CaseRunner {
  return {
    name: "native",
    force,
    async run(cases) {
      const compiled = cases.filter((testCase) => isCompiled(testCase) || testCase.kind === "view");
      const entries = cases.filter(isCompiled).map(({ entry }) => entry);
      const [first] = cases;
      if (first === undefined) return new Map();
      const root = dirname(first.directory);
      let programs: HeadlessPrograms | null = null;
      const runner = nativeRunner({
        suite: basename(root),
        ...options,
        compile: (testCase) => compileUnit((programs ??= new HeadlessPrograms(root, entries)), testCase, force),
      });
      const outcomes = await runner.run(compiled);
      return new Map(
        cases.map((testCase): readonly [string, CaseOutcome] => [
          testCase.name,
          outcomes.get(testCase.name) ?? (testCase.kind === "headless" ? skipDialect("native", testCase) : bug("the native runner gave no outcome")),
        ]),
      );
    },
  };
}

/** An exception of the emit stage is the failure of the case; the runner turns it into one. */
function compileUnit(programs: HeadlessPrograms, testCase: HeadlessCase, force: ForceSet): NativeCompilation {
  const compilation = programs.compile(testCase.entry, { force, stopAfter: STAGE_OF_PHASE.owned });
  const { mir, types, omitted } = compilation.products;
  if (mir === undefined || types === undefined || omitted === undefined) return { kind: "failed", message: failureOf(compilation) ?? bug("a compilation without MIR has a reason") };
  const { name, probes } = testCase;
  const functions = functionsFor("native", testCase).map((fn) => fn.name);
  return { kind: "unit", unit: caseUnit({ ...compilation.products, mir, types, omitted }, compilation.session, { name, functions, probes }) };
}
