// The negative suite is well formed: each program is valid TypeScript and says which
// diagnostics the compiler reports for it. Comparing them needs the compiler.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { DiagCode } from "../../../microts/compiler/support/codes.ts";
import { discoverSuite, parseHeadlessEntry } from "../../../microts/compiler/testing/cases.ts";
import { parseMarkers } from "../../../microts/compiler/testing/diag-markers.ts";
import { corpusProgram } from "../testing/corpus-program.ts";

const directory = fileURLToPath(new URL("./core", import.meta.url));
const programs = readdirSync(directory)
  .sort()
  .map((file) => {
    const path = `${directory}/${file}`;
    return { name: basename(file, ".ts"), file, path, text: readFileSync(path, "utf8") };
  });

describe("negative programs", () => {
  for (const { name, file, path, text } of programs) {
    test(name, () => {
      expect(file).toMatch(/^[a-z][a-z0-9-]*\.ts$/);
      const markers = parseMarkers(text);
      expect(markers.length).toBeGreaterThan(0);
      expect(markers.filter(({ severity }) => severity !== "error")).toEqual([]);

      // The roots of a headless compilation are its case functions.
      const { functions } = parseHeadlessEntry(path, text);
      expect(functions.filter(({ marker }) => marker !== undefined)).toEqual([]);
    });
  }
});

test("TypeScript reports nothing for the programs", () => {
  const { program, diagnostics } = corpusProgram(directory, programs.map(({ path }) => path));
  expect(programs.filter(({ path }) => program.sourceFile(path) === undefined)).toEqual([]);
  expect(diagnostics).toEqual([]);
}, 60_000);

test("each diagnostic has a direct and a disguised program", () => {
  const programsPerCode = new Map<DiagCode, number>();
  for (const { text } of programs) {
    for (const code of new Set(parseMarkers(text).map((marker) => marker.code))) {
      programsPerCode.set(code, (programsPerCode.get(code) ?? 0) + 1);
    }
  }
  expect([...programsPerCode].filter(([, count]) => count < 2)).toEqual([]);
});

test("each way to get a second name has a legal form in the conformance corpus", () => {
  const corpus = discoverSuite(fileURLToPath(new URL("../conformance/core", import.meta.url)));
  const legal = new Set(
    corpus.cases
      .filter(({ name }) => name === "alias-source-dead" || name === "alias-never-written")
      .flatMap((testCase) => (testCase.kind === "headless" ? testCase.functions.map((fn) => fn.name) : [])),
  );
  const ways = programs.filter(({ text }) => parseMarkers(text).some(({ code }) => code === "MT7030")).map(({ name }) => name);
  expect(ways.length).toBeGreaterThanOrEqual(8);
  const legalName = (name: string): string => `case_${name.replace(/^alias-/, "").replaceAll("-", "_")}`;
  expect(ways.filter((name) => !legal.has(legalName(name)))).toEqual([]);
});
