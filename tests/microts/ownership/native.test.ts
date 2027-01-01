// Needs cargo: whether Rust accepts the programs after the pass, and whether they do there
// what they do in the interpreter. All programs are built once, in one project. A cold
// build takes about 20 seconds.

import { beforeAll, describe, expect, test } from "bun:test";
import { emitCaseUnit } from "../../../microts/compiler/backend/rust/emit-case.ts";
import type { HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { cargoPath, nativeRunner } from "../../../microts/compiler/testing/native.ts";
import { comparableText } from "../../../microts/compiler/testing/observation.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { exportsOf, interpret } from "../backend/observe.ts";
import type { Parsed } from "../passes/kit.ts";
import { CASES } from "./cases.ts";
import { owned } from "./kit.ts";
import { randomOwnershipProgram } from "./random-program.ts";

const RANDOM = 100;
const DIRECTORY = import.meta.dir;

describe.skipIf(cargoPath() === undefined)("the compiled output behaves like the program in the interpreter", () => {
  const programs = new Map<string, Parsed>();
  let outcomes: ReadonlyMap<string, CaseOutcome> = new Map();

  const check = (name: string) => {
    const outcome = outcomes.get(name);
    const program = programs.get(name);
    if (program === undefined || outcome?.kind !== "observed") throw new Error(outcome?.kind === "failed" ? outcome.message : `${name} did not run`);
    expect(outcome.observations.map(comparableText)).toEqual(interpret(program).map(comparableText));
  };

  beforeAll(async () => {
    CASES.forEach(({ source }, i) => void programs.set(`case${i}`, owned(source)));
    for (let seed = 1; seed <= RANDOM; seed++) programs.set(`random${seed}`, owned(randomOwnershipProgram(seed)));
    const cases = [...programs].map(([name, { program }]): HeadlessCase => {
      const { functions, probes } = exportsOf(program);
      return { kind: "headless", name, directory: DIRECTORY, entry: `${DIRECTORY}/${name}.mir`, functions: functions.map((fn) => ({ name: fn })), probes };
    });
    const runner = nativeRunner({
      suite: "ownership",
      compile({ name }) {
        const source = programs.get(name);
        if (source === undefined) throw new Error(`no program ${name}`);
        return { kind: "unit", unit: emitCaseUnit(source.program, source.types, { name, ...exportsOf(source.program) }) };
      },
    });
    outcomes = await runner.run(cases);
  }, 300_000);

  test.each(CASES.map(({ name }, i) => [name, i] as const))("%s", (_, i) => check(`case${i}`));

  test("random programs", () => {
    for (let seed = 1; seed <= RANDOM; seed++) check(`random${seed}`);
  });
});
