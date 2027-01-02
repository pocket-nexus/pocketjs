// The front half of the compiler on random programs: each function of an accepted program
// gives the same text in JavaScript and in the MIR interpreter. Long runs use the command
// `bun microts/compiler/testing/fuzz/main.ts`.

import { expect, test } from "bun:test";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { Judge } from "../../../microts/compiler/testing/fuzz/judge.ts";
import type { Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { isDefect } from "../../../microts/compiler/testing/fuzz/report.ts";

const FIRST = 1;
const COUNT = 240;

test("an accepted program gives the values of JavaScript", async () => {
  using judge = new Judge({ stage: "built", timeoutMs: 10_000 });
  const jobs = Array.from({ length: COUNT }, (_, i) => jobOf(randomProgram(FIRST + i)));
  const verdicts = await judge.all(jobs);
  const defects = verdicts.flatMap((verdict, i) => (isDefect(verdict) || verdict.kind === "ill-typed" ? [`seed ${FIRST + i}: ${JSON.stringify(verdict)}`] : []));
  expect(defects).toEqual([]);
  // Neither answer is given to nearly all programs, so both are tested.
  const count = (kind: Verdict["kind"]): number => verdicts.filter((verdict) => verdict.kind === kind).length;
  expect(count("equal")).toBeGreaterThan(COUNT / 4);
  expect(count("rejected")).toBeGreaterThan(COUNT / 10);
}, 120_000);
