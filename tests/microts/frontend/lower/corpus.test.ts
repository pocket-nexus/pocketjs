// The conformance and the negative suite through the frontend.
//
// A program of the conformance suite has no diagnostic, its HIR passes the verifier, and
// the HIR does what the source does. The exceptions are in the pending list of the suite.
// A program of the negative suite has the diagnostics its markers name. Those of the
// analyses after the frontend (MT7xxx) are not reported here: such a program is accepted.
//
// Each suite is one TypeScript program.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseMarkers } from "../../../../microts/compiler/testing/diag-markers.ts";
import { openCorpus } from "./kit.ts";
import { compareWithGuest, errorsOf, instantiate, lowerSuite } from "./suites.ts";

const directory = (path: string): string => fileURLToPath(new URL(path, import.meta.url)).replace(/\/$/, "");

/** What the frontend says of the cases in `pending.json`. */
const PENDING_ERRORS = [
  "class-interface: MT2004 24: new Dog()",
  "class-interface: MT2004 24: new Cat(3)",
  "class-interface: MT2004 28: new Dog()",
  "class-interface: MT2004 28: new Cat(9)",
];

test("the conformance suite is lowered and keeps its meaning", async () => {
  const suite = lowerSuite(directory("../../conformance/core"));
  expect(suite.problems).toEqual([]);
  expect(suite.cases.length).toBeGreaterThan(190);
  expect(errorsOf(suite)).toEqual(PENDING_ERRORS);
  expect([...new Set(suite.cases.filter(({ test: { pending } }) => pending !== undefined).map(({ test: { name } }) => name))]).toEqual([...new Set(PENDING_ERRORS.map((text) => text.slice(0, text.indexOf(":"))))]);
  expect(suite.cases.filter(({ test: { pending }, lowered }) => pending === undefined && lowered.diagnostics.length > 0).map(({ test: { name } }) => name)).toEqual([]);
  expect(await compareWithGuest(suite)).toEqual([]);
}, 60_000);

test("the negative suite has the diagnostics its markers name", () => {
  const corpus = openCorpus(directory("../../negative/core"));
  expect(corpus.entries.length).toBeGreaterThan(80);
  const problems = corpus.entries.flatMap((entry) => {
    const markers = parseMarkers(readFileSync(entry, "utf8"));
    const lowered = corpus.lower(entry);
    const before = lowered.session.diagnostics.count;
    const isAccepted = lowered.diagnostics.every(({ severity }) => severity !== "error");
    const instances = isAccepted ? instantiate(lowered).problems : [];
    const diagnostics = [...lowered.diagnostics, ...lowered.session.diagnostics.all().slice(before)];
    const isForAnalysis = markers.every(({ code }) => code.startsWith("MT7"));
    if (isForAnalysis && diagnostics.length === 0) return instances.map((text) => `${corpus.nameOf(entry)}: ${text}`);
    const report = corpus.compareMarkers({ ...lowered, diagnostics }, entry);
    return report === "" ? [] : [`${corpus.nameOf(entry)}: ${report}`];
  });
  expect(problems).toEqual([]);
}, 60_000);
