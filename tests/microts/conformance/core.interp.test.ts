// The core corpus on the MIR interpreter, compared with the guest: the front half of the
// compiler (source to MIR in the phase "built") and the interpreter.
import { beforeAll, describe, expect, test } from "bun:test";
import { formatReport, runSuite, type SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { interpRunner } from "../../../microts/compiler/testing/interp.ts";
import { CORE, expectedStatus, wrongMarkedValues } from "./corpus.ts";

let report: SuiteReport;
beforeAll(async () => {
  report = await runSuite(CORE.directory, [guestRunner(), interpRunner()]);
}, 180_000);

describe("core corpus on the guest and the interpreter", () => {
  for (const testCase of CORE.cases) {
    test(testCase.name, () => {
      const cases = report.cases.filter(({ name }) => name === testCase.name);
      expect(formatReport({ ...report, cases })).toStartWith(expectedStatus(testCase));
    });
  }

  test("a marked function gives the value its marker states", () => {
    expect(wrongMarkedValues(report, "interp")).toEqual([]);
  });
});
