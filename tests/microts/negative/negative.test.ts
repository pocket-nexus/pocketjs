// The negative suite: each program is valid TypeScript, says which errors the compiler reports
// for it, and has those errors and no other one. The file compiles every program, which takes
// a few seconds.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGES } from "../../../microts/compiler/driver/compile.ts";
import type { DiagCode } from "../../../microts/compiler/support/codes.ts";
import { discoverSuite, parseHeadlessEntry } from "../../../microts/compiler/testing/cases.ts";
import { compareDiagnostics, parseMarkers } from "../../../microts/compiler/testing/diag-markers.ts";
import { HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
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

// The stages behind the lowering transform a program that was accepted, so none of them rejects one.
describe("the compiler reports the marked errors", () => {
  const behind = STAGES.slice(STAGES.indexOf("lower") + 1);
  // One TypeScript program holds all files. The first test creates it.
  let compiler: HeadlessPrograms | undefined;
  for (const { name, path, text } of programs) {
    test(name, () => {
      compiler ??= new HeadlessPrograms(directory, programs.map((program) => program.path));
      const { session, result } = compiler.compile(path);
      const { sources, diagnostics } = session;
      const file = sources.fileByPath(path);
      if (file === undefined) throw new Error("the compiler did not read the program");
      const errors = diagnostics.all().filter(({ severity }) => severity === "error");
      expect(compareDiagnostics(parseMarkers(text), errors, sources, file).report).toBe("");
      expect(result.outcome).toEqual({ kind: "errors", after: expect.any(String) });
      expect(result.timings.filter(({ stage }) => behind.includes(stage))).toEqual([]);
    }, 30_000);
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

const corpus = discoverSuite(fileURLToPath(new URL("../conformance/core", import.meta.url)));
/** The functions of the named cases of the conformance corpus. */
const legalForms = (...cases: readonly string[]): ReadonlySet<string> =>
  new Set(
    corpus.cases
      .filter(({ name }) => cases.includes(name))
      .flatMap((testCase) => (testCase.kind === "headless" ? testCase.functions.map((fn) => fn.name) : [])),
  );
const programsWith = (wanted: DiagCode): readonly string[] =>
  programs.filter(({ text }) => parseMarkers(text).some(({ code }) => code === wanted)).map(({ name }) => name);
const withoutLegalForm = (names: readonly string[], prefix: string, legal: ReadonlySet<string>): readonly string[] =>
  names.filter((name) => !name.startsWith(prefix) || !legal.has(`case_${name.slice(prefix.length).replaceAll("-", "_")}`));

test("each way to get a second name has a legal form in the conformance corpus", () => {
  const ways = programsWith("MT7030");
  expect(ways.length).toBeGreaterThanOrEqual(8);
  expect(withoutLegalForm(ways, "alias-", legalForms("alias-source-dead", "alias-never-written", "alias-positions", "null-aliases"))).toEqual([]);
});

test("each target that can name two objects has a legal form in the conformance corpus", () => {
  const targets = programsWith("MT7031");
  expect(targets.length).toBeGreaterThan(0);
  expect(withoutLegalForm(targets, "target-", legalForms("mut-target-chosen"))).toEqual([]);
});
