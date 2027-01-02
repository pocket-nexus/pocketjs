// The compiler starts only on a program TypeScript accepts under the options it forces.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { discoverSuite } from "../../../microts/compiler/testing/cases.ts";
import { corpusProgram } from "../testing/corpus-program.ts";

const suite = discoverSuite(fileURLToPath(new URL("./core", import.meta.url)));
const entries = suite.cases.map(({ entry }) => entry);
const { program, diagnostics } = corpusProgram(suite.directory, entries);

test("every case entry is in the program", () => {
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.filter((entry) => program.sourceFile(entry) === undefined)).toEqual([]);
});

test("the compiler checks indexed reads and absent values", () => {
  const { strict, strictNullChecks, noUncheckedIndexedAccess } = program.program.getCompilerOptions();
  expect({ strict, strictNullChecks, noUncheckedIndexedAccess }).toEqual({
    strict: true,
    strictNullChecks: true,
    noUncheckedIndexedAccess: true,
  });
});

test("TypeScript reports nothing for the cases", () => {
  expect(diagnostics).toEqual([]);
}, 60_000);
