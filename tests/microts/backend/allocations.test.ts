// Needs cargo. How often the compiled output asks for memory while it builds a text: the
// functions of a case of the corpus, with two numbers of turns. A form that is built anew in
// each turn shows as ten times the count.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { emitCaseUnit } from "../../../microts/compiler/backend/rust/emit-case.ts";
import { STAGE_OF_PHASE } from "../../../microts/compiler/driver/stages-mir.ts";
import type { HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { failureOf, HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
import { cargoPath, nativeAllocations } from "../../../microts/compiler/testing/native.ts";
import { CORE } from "../conformance/corpus.ts";

const SOURCE = join(CORE.directory, "str-append-turns/main.ts");
const DIRECTORY = join(fileURLToPath(new URL("../../../", import.meta.url)), ".pocket-build/microts-conformance", `allocations-${process.pid}`);

/** A function of the case, the turns it gets, and its allocations. A text that grows doubles its room. */
const ALLOCATIONS: readonly (readonly [fn: string, turns: number, count: number])[] = [
  ["plus", 1000, 10],
  ["plus", 10000, 14],
  ["template", 1000, 11],
  ["template", 10000, 15],
  ["several", 1000, 12],
  ["several", 10000, 16],
  ["field", 1000, 11],
  ["field", 10000, 14],
  // One for the first text, and one for each turn.
  ["doubled", 8, 9],
  ["doubled", 16, 17],
  // A turn keeps the text from before the write, adds to the target, makes the part, and joins the two.
  ["written", 1000, 3999],
  ["written", 10000, 39999],
  ["front", 1000, 1000],
  ["front", 10000, 10000],
];

const nameOf = (fn: string, turns: number): string => `${fn}_${turns}`;

describe.skipIf(cargoPath() === undefined)("the allocations of a text that is built in a loop", () => {
  let counts: ReadonlyMap<string, number> = new Map();

  beforeAll(async () => {
    mkdirSync(DIRECTORY, { recursive: true });
    const entry = join(DIRECTORY, "main.ts");
    const calls = ALLOCATIONS.map(([fn, turns]) => `export function ${nameOf(fn, turns)}(): i32 { return ${fn}(${turns}); }\n`);
    writeFileSync(entry, readFileSync(SOURCE, "utf8") + calls.join(""));
    const { mir, types } = compiled(entry);
    const functions = ALLOCATIONS.map(([fn, turns]) => nameOf(fn, turns));
    const testCase: HeadlessCase = { kind: "headless", name: "text", directory: DIRECTORY, entry, functions: functions.map((name) => ({ name })), probes: [] };
    const unit = emitCaseUnit(mir, types, { name: testCase.name, functions, probes: [], directory: DIRECTORY });
    counts = await nativeAllocations(testCase, { suite: "allocations", compile: () => ({ kind: "unit", unit }) });
  }, 300_000);

  afterAll(() => rmSync(DIRECTORY, { recursive: true, force: true }));

  test.each(ALLOCATIONS)("%s with %i turns", (fn, turns, count) => {
    expect(counts.get(nameOf(fn, turns))).toBe(count);
  });
});

function compiled(entry: string) {
  const compilation = new HeadlessPrograms(DIRECTORY, [entry]).compile(entry, { verify: false, stopAfter: STAGE_OF_PHASE.owned });
  const { mir, types } = compilation.products;
  if (mir === undefined || types === undefined) throw new Error(failureOf(compilation) ?? "no MIR");
  return { mir, types };
}
