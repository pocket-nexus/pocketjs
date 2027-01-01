// The Vue reactivity corpus on the guest: state, computed values and watchers without views. Each
// function of a case is called in one frame of the frame loop. The MIR interpreter and the native
// build are compared with these observations; this file checks that the corpus itself is well formed.
import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { discoverSuite, type CaseFunction, type HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { corpusProgram } from "../testing/corpus-program.ts";

const suite = discoverSuite(fileURLToPath(new URL("./vue-reactive", import.meta.url)));
const headless = suite.cases.filter((testCase): testCase is HeadlessCase => testCase.kind === "headless");

const outcomes = new Map<string, CaseOutcome>();
beforeAll(async () => {
  for (const [name, outcome] of await guestRunner().run(headless)) outcomes.set(name, outcome);
}, 180_000);

const runsOnGuest = ({ marker }: CaseFunction): boolean => marker?.kind !== "native-only";
const trapsOnGuest = ({ name }: CaseFunction): boolean => name.startsWith("case_trap_");

describe("vue-reactive corpus", () => {
  test("every directory is a headless case that uses Vue", () => {
    expect(suite.problems).toEqual([]);
    expect(headless.length).toBeGreaterThan(0);
    expect(headless.map(({ name }) => name)).toEqual(suite.cases.map(({ name }) => name));
    expect(headless.filter(({ framework }) => framework !== "vue").map(({ name }) => name)).toEqual([]);
  });

  test("a marker states what the native code does", () => {
    const missing = headless.flatMap(({ name, functions }) =>
      functions
        .filter(({ marker }) => marker !== undefined && !/; native (value .+|trap)$|^native value .+$/.test(marker.reason))
        .map((fn) => `${name}/${fn.name}`),
    );
    expect(missing).toEqual([]);
  });

  test("TypeScript reports nothing under the options the compiler forces", () => {
    expect(corpusProgram(suite.directory, suite.cases.map(({ entry }) => entry)).diagnostics).toEqual([]);
  }, 60_000);
});

describe("vue-reactive corpus on the guest", () => {
  for (const { name, functions, probes } of headless) {
    test(name, () => {
      const outcome = outcomes.get(name);
      if (outcome?.kind !== "observed") throw new Error(`not observed: ${Bun.inspect(outcome)}`);
      const { observations } = outcome;
      const outcomeOf = functions.filter(runsOnGuest).map((fn) => `${trapsOnGuest(fn) ? "trap" : "result"} ${fn.name}`);
      const observed = observations.filter(({ kind }) => kind === "trap" || kind === "result");
      expect(observed.map(({ kind, fn }) => `${kind} ${fn}`)).toEqual(outcomeOf);

      const returned = observed.filter(({ kind }) => kind === "result");
      expect(observations.filter(({ kind }) => kind === "probe")).toHaveLength(returned.length * probes.length);
    });
  }
});
