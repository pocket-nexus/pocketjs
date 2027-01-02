// The alias analysis on the conformance corpus and on the negative suite. This file lowers
// every program of both, so it takes several seconds.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderDiagnostic } from "../../../microts/compiler/support/diag.ts";
import { openCorpus } from "../frontend/lower/kit.ts";
import { ROOT } from "../syntax/fixtures.ts";
import { analyseLowered } from "./alias-kit.ts";

const CODES: readonly string[] = ["MT7030", "MT7031", "MT7032", "MT7033"];

test("every conformance program is accepted", () => {
  const corpus = openCorpus(join(ROOT, "tests/microts/conformance/core"));
  const rejected: string[] = [];
  let analysed = 0;
  for (const entry of corpus.entries) {
    const result = analyseLowered(corpus.lower(entry));
    if (result === null) continue;
    analysed++;
    for (const diagnostic of result.diagnostics) rejected.push(renderDiagnostic(diagnostic, result.lowered.session.sources));
  }
  expect(rejected.join("\n\n")).toBe("");
  expect(analysed).toBeGreaterThan(150);
}, 60_000);

test("every negative program with a code of this analysis is rejected with that code at the marked line", () => {
  const corpus = openCorpus(join(ROOT, "tests/microts/negative/core"));
  const wrong: string[] = [];
  let analysed = 0;
  for (const entry of corpus.entries) {
    const text = readFileSync(entry, "utf8");
    if (!CODES.some((code) => text.includes(code))) continue;
    const lowered = corpus.lower(entry);
    const result = analyseLowered(lowered);
    const diagnostics = result === null ? lowered.diagnostics : result.diagnostics;
    const difference = corpus.compareMarkers({ ...lowered, diagnostics }, entry);
    if (difference !== "") wrong.push([`${corpus.nameOf(entry)}: ${difference}`, ...diagnostics.map((diagnostic) => renderDiagnostic(diagnostic, lowered.session.sources))].join("\n"));
    analysed++;
  }
  expect(wrong.join("\n\n")).toBe("");
  expect(analysed).toBeGreaterThan(40);
}, 60_000);
