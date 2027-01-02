// The core corpus on the guest. The MIR interpreter and the native build are compared with
// these observations; this file checks that the corpus itself is well formed.
import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { discoverSuite, type CaseFunction, type HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";

const suite = discoverSuite(fileURLToPath(new URL("./core", import.meta.url)));
const headless = suite.cases.filter((testCase): testCase is HeadlessCase => testCase.kind === "headless");

const outcomes = new Map<string, CaseOutcome>();
beforeAll(async () => {
  for (const [name, outcome] of await guestRunner().run(headless)) outcomes.set(name, outcome);
}, 180_000);

const runsOnGuest = ({ marker }: CaseFunction): boolean => marker?.kind !== "native-only";
const trapsOnGuest = ({ name }: CaseFunction): boolean => name.startsWith("case_trap_");

describe("core corpus", () => {
  test("every directory is a headless case", () => {
    expect(suite.problems).toEqual([]);
    expect(headless.map(({ name }) => name)).toEqual(suite.cases.map(({ name }) => name));
  });

  test("a marker states what the native code does", () => {
    const missing = headless.flatMap(({ name, functions }) =>
      functions
        .filter(({ marker }) => marker !== undefined && !/; native (value .+|trap)$|^native value .+$/.test(marker.reason))
        .map((fn) => `${name}/${fn.name}`),
    );
    expect(missing).toEqual([]);
  });
});

describe("core corpus on the guest", () => {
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
