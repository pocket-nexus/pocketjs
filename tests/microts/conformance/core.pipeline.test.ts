// The core corpus through every stage of the compiler, without running the programs.
import { beforeAll, describe, expect, test } from "bun:test";
import { type Compilation, compileMir, DUMPS } from "../../../microts/compiler/driver/compile.ts";
import { failureOf, HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { CORE, headlessCases } from "./corpus.ts";

const cases = headlessCases.filter(({ pending }) => pending === undefined);
const entries = cases.map(({ entry }) => entry);
/** By entry. The dumps are all there are. */
const compiled = new Map<string, Compilation>();

beforeAll(() => {
  const programs = new HeadlessPrograms(CORE.directory, entries);
  for (const entry of entries) compiled.set(entry, programs.compile(entry, { emit: DUMPS }));
}, 120_000);

function compilationOf(entry: string): Compilation {
  const compilation = compiled.get(entry);
  if (compilation === undefined) throw new Error(`${entry} was not compiled`);
  return compilation;
}

describe("no stage reports anything for a program of the corpus", () => {
  for (const { name, entry } of cases) {
    test(name, () => {
      const compilation = compilationOf(entry);
      expect(failureOf(compilation)).toBeNull();
      expect(compilation.session.diagnostics.all()).toEqual([]);
    });
  }
});

describe("the text form of MIR loses nothing", () => {
  for (const { name, entry } of cases) {
    test(name, () => {
      const { dumps } = compilationOf(entry).result;
      for (const dump of ["mir-built", "mir-repr", "mir-owned"]) {
        const text = dumps.get(dump);
        // A stage before the dump stopped, which is the failure of another test.
        if (text === undefined) continue;
        const parsed = parseMir(text);
        if ("errors" in parsed) throw new Error(`${dump}: ${parsed.errors.map(formatParseError).join("\n")}`);
        expect(printProgram(parsed.program, parsed.types)).toBe(text);
      }
      // The passes find everything they read in the text.
      const built = dumps.get("mir-built");
      if (built === undefined || !dumps.has("rust")) return;
      const again = compileMir({ text: built, path: `${CORE.directory}/${name}/program.mir`, options: { verify: true, emit: ["mir-owned"] } });
      expect(failureOf(again)).toBeNull();
      expect(again.result.dumps.get("mir-owned")).toBe(dumps.get("mir-owned") ?? "");
    });
  }
});

test("the output depends on the program alone", () => {
  // In the other order, so that state one compilation leaves behind shows in another one.
  const programs = new HeadlessPrograms(CORE.directory, entries);
  const changed = [...entries].reverse().flatMap((entry) => {
    const { dumps } = programs.compile(entry, { emit: DUMPS }).result;
    const before = compilationOf(entry).result.dumps;
    return [...DUMPS].filter((dump) => dumps.get(dump) !== before.get(dump)).map((dump) => `${entry}: ${dump}`);
  });
  expect(changed).toEqual([]);
}, 120_000);
