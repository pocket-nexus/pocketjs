// The core corpus on the MIR interpreter in the phase "owned", compared with the guest: the
// passes up to the ownership pass keep what the program does, and no run breaks a rule of
// ownership, which the interpreter checks in this phase.
import { beforeAll, describe, expect, test } from "bun:test";
import { formatReport, runSuite, type SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { interpRunner } from "../../../microts/compiler/testing/interp.ts";
import { CORE, expectedStatus, wrongMarkedValues } from "./corpus.ts";

let report: SuiteReport;
beforeAll(async () => {
  report = await runSuite(CORE.directory, [guestRunner(), interpRunner({ phase: "owned" })]);
}, 180_000);

describe("core corpus on the guest and the interpreter of owned MIR", () => {
  for (const testCase of CORE.cases) {
    test(testCase.name, () => {
      const cases = report.cases.filter(({ name }) => name === testCase.name);
      expect(formatReport({ ...report, cases })).toStartWith(expectedStatus(testCase));
    });
  }

  test("a marked function gives the value its marker states", () => {
    expect(wrongMarkedValues(report, "interp-owned")).toEqual([]);
  });
});
