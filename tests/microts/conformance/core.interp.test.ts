// The core corpus on the MIR interpreter, compared with the guest: the front half of the
// compiler (source to MIR in the phase "built") and the interpreter. The file compiles and
// runs every directory on both, which takes about five seconds.
import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { discoverSuite, type HeadlessCase } from "../../../microts/compiler/testing/cases.ts";
import { formatReport, runSuite, type SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { HeadlessPrograms } from "../../../microts/compiler/testing/headless.ts";
import { interpRunner } from "../../../microts/compiler/testing/interp.ts";
import type { Observation } from "../../../microts/compiler/testing/observation.ts";

const directory = fileURLToPath(new URL("./core", import.meta.url));
const suite = discoverSuite(directory);
const headless = suite.cases.filter((testCase): testCase is HeadlessCase => testCase.kind === "headless");

let report: SuiteReport;
beforeAll(async () => {
  report = await runSuite(directory, [guestRunner(), interpRunner()]);
}, 180_000);

describe("core corpus on the guest and the interpreter", () => {
  for (const { name, pending } of suite.cases) {
    test(name, () => {
      const cases = report.cases.filter((testCase) => testCase.name === name);
      expect(formatReport({ ...report, cases })).toStartWith(`${pending === undefined ? "passed" : "pending"} ${name}\n`);
    });
  }

  // The comparison with the guest leaves these functions out. Their comment says what they give.
  test("a marked function gives the value its marker states", () => {
    const wrong = headless.flatMap(({ name, functions }) => {
      const outcome = report.cases.find((testCase) => testCase.name === name)?.outcomes.get("interp");
      const observations = outcome?.kind === "observed" ? outcome.observations : [];
      return functions.flatMap((fn) => {
        if (fn.marker === undefined) return [];
        const stated = /(?:^|; )native (?:value (.+)|(trap))$/.exec(fn.marker.reason);
        const value = stated?.[1];
        // A text is written with escapes where the canonical form has the character.
        const expected = stated?.[2] ?? (value === undefined ? "nothing" : /^["[]/.test(value) ? canon(JSON.parse(value)) : value);
        const found = observations.filter((o) => o.fn === fn.name).flatMap(ending);
        return found.length === 1 && found[0] === expected ? [] : [`${name}/${fn.name}: ${found.join(", ")} instead of ${expected}`];
      });
    });
    expect(wrong).toEqual([]);
  });
});

/** How a call ended. */
function ending(observation: Observation): readonly string[] {
  if (observation.kind === "trap") return ["trap"];
  return observation.kind === "result" ? [observation.text] : [];
}

test("the output depends on the program alone", () => {
  const cases = headless.filter(({ pending }) => pending === undefined);
  const entries = cases.map(({ entry }) => entry);
  const print = (programs: HeadlessPrograms, entry: string): string => {
    const { output } = programs.compile(entry);
    return output === null ? "rejected" : printProgram(output.mir, output.types);
  };
  const first = new HeadlessPrograms(directory, entries);
  const texts = new Map(entries.map((entry) => [entry, print(first, entry)]));
  // In the other order, so that state one compilation leaves behind shows in another one.
  const second = new HeadlessPrograms(directory, entries);
  const changed = [...entries].reverse().filter((entry) => print(second, entry) !== texts.get(entry));
  expect(changed).toEqual([]);
}, 60_000);
