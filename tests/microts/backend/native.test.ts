// Needs cargo: every program of this directory is built once, in one project. A cold build
// takes a few seconds, a warm one less than one.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { emitCaseUnit } from "../../../microts/compiler/backend/rust/emit-case.ts";
import type { HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { cargoPath, nativeRunner } from "../../../microts/compiler/testing/native.ts";
import { comparableText, formatObservation, type Observation } from "../../../microts/compiler/testing/observation.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { deepCopiesProgram, linksProgram } from "./links.ts";
import { numbersProgram } from "./numbers.ts";
import { operationsProgram } from "./operations.ts";
import { exportsOf, interpret, type Program, programOf } from "./observe.ts";

/** A comment of a program with a line the native runner observes. */
const EXPECTED = "// OBSERVED: ";
/** The programs without expected lines. */
const GENERATED: ReadonlySet<string> = new Set(["links", "numbers", "operations"]);
/** The interpreter copies a value of any depth. */
const DEEP_COPIES = "deep-copies";
const DIRECTORY = fileURLToPath(new URL("./programs/", import.meta.url));
const TEXTS = new Map<string, string>([
  [DEEP_COPIES, deepCopiesProgram()],
  ["links", linksProgram()],
  ["numbers", numbersProgram()],
  ["operations", operationsProgram()],
  ...readdirSync(DIRECTORY).filter((file) => file.endsWith(".mir")).sort().map((file) => [file.slice(0, -".mir".length), readFileSync(DIRECTORY + file, "utf8")] as const),
]);

describe.skipIf(cargoPath() === undefined)("the compiled output behaves like the program in the interpreter", () => {
  let outcomes: ReadonlyMap<string, CaseOutcome> = new Map();
  const programs = new Map<string, Program>();

  beforeAll(async () => {
    for (const [name, text] of TEXTS) programs.set(name, programOf(text));
    const cases = [...programs].map(([name, { program }]): HeadlessCase => {
      const { functions, probes } = exportsOf(program);
      return { kind: "headless", name, directory: DIRECTORY, entry: `${DIRECTORY}${name}.mir`, functions: functions.map((fn) => ({ name: fn })), probes };
    });
    const runner = nativeRunner({
      suite: "backend",
      compile({ name }) {
        const source = programs.get(name);
        if (source === undefined) throw new Error(`no program ${name}`);
        return { kind: "unit", unit: emitCaseUnit(source.program, source.types, { name, ...exportsOf(source.program) }) };
      },
    });
    outcomes = await runner.run(cases);
  }, 300_000);

  const observed = (name: string): readonly Observation[] => {
    const outcome = outcomes.get(name);
    if (outcome?.kind !== "observed") throw new Error(outcome?.kind === "failed" ? outcome.message : `${name} did not run`);
    return outcome.observations;
  };

  test("a copy that is nested deeper than the stack holds stops the program", () => {
    const texts = observed(DEEP_COPIES).map(formatObservation);
    expect(texts.length).toBeGreaterThan(3);
    expect(texts.filter((text) => !/^trap \w+ "recursion limit"$/.test(text))).toEqual([]);
  });

  test.each([...TEXTS.keys()].filter((name) => name !== DEEP_COPIES))("%s", (name) => {
    const observations = observed(name);
    const source = programs.get(name);
    if (source === undefined) throw new Error(`no program ${name}`);
    expect(observations.map(comparableText)).toEqual(interpret(source).map(comparableText));
    if (GENERATED.has(name)) return;
    // The lines written in the program hold for both, should they fail in the same way.
    const expected = (TEXTS.get(name) ?? "").split("\n").flatMap((line) => (line.startsWith(EXPECTED) ? [line.slice(EXPECTED.length)] : []));
    expect(expected.length).toBeGreaterThan(0);
    expect(observations.map(formatObservation).filter((line) => expected.includes(line))).toEqual(expected);
  });
});
