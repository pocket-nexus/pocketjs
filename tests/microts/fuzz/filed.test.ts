// The reduction of a program with a defect and its report, with judges that answer by a rule.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ForceName } from "../../../microts/compiler/driver/force.ts";
import { Filed, judgeFor, reduce } from "../../../microts/compiler/testing/fuzz/filed.ts";
import { Judge } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { NativeJudge } from "../../../microts/compiler/testing/fuzz/native-batch.ts";
import type { Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { type DefectVerdict, shapeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
import type { Judging } from "../../../microts/compiler/testing/fuzz/shrink.ts";
import { printProgram } from "../../../microts/compiler/testing/fuzz/tree.ts";

const parent = fileURLToPath(new URL("../../../.pocket-build/microts-fuzz-tests/", import.meta.url));
mkdirSync(parent, { recursive: true });
const scratch = mkdtempSync(join(parent, "run-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const DIFFERENT: DefectVerdict = { kind: "defect", class: "different", stage: "native", detail: "JavaScript: 1\ncompiled:   2", force: "dyn.tree" };
const EQUAL: Verdict = { kind: "equal", trapped: false };
const PROGRAM = randomProgram(3);
const SOURCE = printProgram(PROGRAM);

const judging = (verdictOf: (source: string) => Verdict): Judging => ({
  async *run(jobs) {
    for (const { source } of jobs) yield verdictOf(source);
  },
});

/** A directory for the reports of one test. */
function directory(name: string): string {
  const path = join(scratch, name);
  mkdirSync(path);
  return path;
}

describe("the judge of a reduction", () => {
  const force = [new Set<ForceName>(["state.scope"]), new Set<ForceName>(["dyn.tree"])];

  test("a defect of native code needs builds, and one of an earlier stage does not", () => {
    using judge = new Judge({ stage: "native", timeoutMs: 1000, force });
    expect(judgeFor(DIFFERENT, judge)).toBeInstanceOf(NativeJudge);
    expect(judgeFor({ ...DIFFERENT, stage: "owned" }, judge)).toBe(judge);
    expect(judgeFor({ kind: "rejected", code: "MT7030", message: "", rendered: "" }, judge)).toBe(judge);
  });
});

test("the smaller program is filed with the command that shows it", async () => {
  const judge = judging((source) => (source.includes("case_") ? DIFFERENT : EQUAL));
  const small = await reduce(PROGRAM, DIFFERENT, judge);
  expect(printProgram(small).length).toBeLessThan(SOURCE.length);
  const out = directory("reduced");
  expect(await new Filed(out).add(PROGRAM, DIFFERENT, small, judge)).toBe(`  reported in ${join(out, "back-fuzz-different-1")}.md`);
  expect(readFileSync(join(out, "back-fuzz-different-1.ts"), "utf8")).toBe(printProgram(small));
  const report = readFileSync(join(out, "back-fuzz-different-1.md"), "utf8");
  expect(report).toContain("back-fuzz-different-1.ts --stage native --force dyn.tree\n");
  expect(report).toContain("then reduced. Stage: `native`, with the forced forms `dyn.tree`");

  // The reports of an earlier run count.
  expect(await new Filed(out).add(PROGRAM, DIFFERENT, small, judge)).toBe("  a program of this shape is reported");
  expect(readdirSync(out)).toHaveLength(2);
});

test("a smaller program without the defect is not filed: the program that was found is", async () => {
  const small = await reduce(PROGRAM, DIFFERENT, judging(() => DIFFERENT));
  expect(shapeOf(printProgram(small))).not.toBe(shapeOf(SOURCE));
  for (const [name, again] of [["equal", EQUAL], ["other", { ...DIFFERENT, stage: "built" }]] as const) {
    const out = directory(name);
    const printed = await new Filed(out).add(PROGRAM, DIFFERENT, small, judging(() => again));
    expect(printed).toContain("the reduced program does not show the defect when it runs again, so the program is filed as it was found\n");
    expect(readFileSync(join(out, "back-fuzz-different-1.ts"), "utf8")).toBe(SOURCE);
    const report = readFileSync(join(out, "back-fuzz-different-1.md"), "utf8");
    expect(report).toContain("and not reduced. Stage: `native`");
    expect(report).toContain("compiled:   2");
  }
});

test("a hang is filed when it shows with the time of the command, not with that of a step", async () => {
  const hang: DefectVerdict = { kind: "defect", class: "hang", stage: "owned", detail: "no answer" };
  const given: (number | undefined)[] = [];
  const slow = (isSlow: (timeoutMs: number | undefined) => boolean): Judging => ({
    async *run(jobs, timeoutMs) {
      given.push(timeoutMs);
      for (const _ of jobs) yield isSlow(timeoutMs) ? hang : EQUAL;
    },
  });
  // Each program takes longer than a step of the reduction, and none takes as long as the command waits.
  const judge = slow((timeoutMs) => timeoutMs !== undefined);
  const small = await reduce(PROGRAM, hang, judge, 200);
  expect(given.every((timeoutMs) => timeoutMs !== undefined)).toBe(true);
  const out = directory("slow");
  expect(await new Filed(out).add(PROGRAM, hang, small, judge)).toContain("filed as it was found");
  expect(given.at(-1)).toBeUndefined();
  expect(readdirSync(out).sort()).toEqual(["own-fuzz-hang-1.md", "own-fuzz-hang-1.ts"]);
  expect(readFileSync(join(out, "own-fuzz-hang-1.md"), "utf8")).toContain("own-fuzz-hang-1.ts --stage owned\n");
});
