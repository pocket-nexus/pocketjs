// The core corpus as native code, compared with the guest: the whole compiler. All
// directories are modules of one Cargo project, which is built once.
import { beforeAll, describe, expect, test } from "bun:test";
import { formatReport, runSuite, type SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";
import { nativeCorpusRunner } from "../../../microts/compiler/testing/native-corpus.ts";
import { CORE, expectedStatus, wrongMarkedValues } from "./corpus.ts";

const cargo = cargoPath();
if (cargo === undefined) console.warn("core corpus as native code: skipped, cargo is not installed");

describe.skipIf(cargo === undefined)("core corpus on the guest and as native code", () => {
  let report: SuiteReport;
  beforeAll(async () => {
    report = await runSuite(CORE.directory, [guestRunner(), nativeCorpusRunner()]);
  }, 1_200_000);

  for (const testCase of CORE.cases) {
    test(testCase.name, () => {
      const cases = report.cases.filter(({ name }) => name === testCase.name);
      expect(formatReport({ ...report, cases })).toStartWith(expectedStatus(testCase));
    });
  }

  test("a marked function gives the value its marker states", () => {
    expect(wrongMarkedValues(report, "native")).toEqual([]);
  });
});
