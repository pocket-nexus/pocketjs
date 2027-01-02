// What a run of the command says by its exit code: 1 for a defect, 2 when it found none and
// shows nothing about the compiler, and 0 otherwise.

import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { doubtsOf, LEAST_ACCEPTED } from "../../../microts/compiler/testing/fuzz/expected.ts";
import type { Response } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { main } from "../../../microts/compiler/testing/fuzz/main.ts";
import type { Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";

const parent = fileURLToPath(new URL("../../../.pocket-build/microts-fuzz-tests/", import.meta.url));
mkdirSync(parent, { recursive: true });
const scratch = mkdtempSync(join(parent, "outcome-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const EQUAL: Verdict = { kind: "equal", trapped: false };
const ALIAS: Verdict = { kind: "rejected", code: "MT7030", message: "an alias", rendered: "" };
const TYPE: Verdict = { kind: "rejected", code: "MT2012", message: "a type", rendered: "" };
const ILL_TYPED: Verdict = { kind: "ill-typed", errors: ["line 1: an error"] };
const DEFECT: Verdict = { kind: "defect", class: "different", stage: "built", detail: "1 and 2" };
const many = (count: number, verdict: Verdict): readonly Verdict[] => Array.from({ length: count }, () => verdict);

/** Runs the command with what it prints. */
async function run(args: readonly string[]): Promise<{ readonly status: number; readonly printed: string }> {
  const lines: string[] = [];
  const print = spyOn(console, "log").mockImplementation((...values: readonly unknown[]) => void lines.push(values.join(" ")));
  try {
    return { status: await main(args), printed: lines.join("\n") };
  } finally {
    print.mockRestore();
  }
}

/** Runs the command with a judging process that gives each program this verdict. */
async function runWith(verdict: Verdict, args: readonly string[]): ReturnType<typeof run> {
  const real = Bun.spawn.bind(Bun);
  const line = (response: Response): string => `echo '${JSON.stringify(response)}'`;
  // The first request has the programs, and each one behind it asks for a verdict.
  const script = `while read -r request; do case "$request" in *'"kind":"load"'*) ${line({ kind: "loaded" })};; *) ${line({ kind: "judged", verdict })};; esac; done`;
  const spy = spyOn(Bun, "spawn").mockImplementation(() => real(["sh", "-c", script], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
  try {
    return await run(args);
  } finally {
    spy.mockRestore();
  }
}

describe("a run says something about the compiler", () => {
  test("when it accepts enough programs and refuses the others for what they are written to show", () => {
    expect(doubtsOf([EQUAL, ALIAS, DEFECT, { kind: "excluded", reason: "no end" }])).toEqual([]);
    expect(doubtsOf([...many(LEAST_ACCEPTED, EQUAL), ...many(100 - LEAST_ACCEPTED, ALIAS)])).toEqual([]);
  });

  test("and not with an ill-typed program, a code of another rule, or too few accepted ones", () => {
    expect(doubtsOf([EQUAL, ILL_TYPED])).toEqual(["1 programs are ill-typed, which is a defect of the generator"]);
    expect(doubtsOf([EQUAL, TYPE, TYPE])).toEqual(["2 programs are rejected with MT2012, which no generated program should get"]);
    expect(doubtsOf([...many(LEAST_ACCEPTED - 1, EQUAL), ...many(101 - LEAST_ACCEPTED, ALIAS)])).toEqual([`the compiler accepts ${LEAST_ACCEPTED - 1}% of the programs, less than ${LEAST_ACCEPTED}%`]);
    // The share of a few programs says nothing.
    expect(doubtsOf(many(99, ALIAS))).toEqual([]);
  });
});

describe("the exit code", () => {
  for (const [name, verdict, count, status, doubt] of [
    ["0 for programs that are equal", EQUAL, 3, 0, null],
    ["1 for a defect", DEFECT, 1, 1, null],
    ["2 for ill-typed programs", ILL_TYPED, 1, 2, "1 programs are ill-typed"],
    ["2 for a code that no program should get", TYPE, 1, 2, "1 programs are rejected with MT2012"],
    ["2 for a compiler that refuses nearly all programs", ALIAS, 100, 2, "the compiler accepts 0% of the programs"],
  ] as const) {
    test(name, async () => {
      const outcome = await runWith(verdict, ["--count", String(count), "--shrink", "0"]);
      expect(outcome.status).toBe(status);
      if (doubt === null) expect(outcome.printed).not.toContain("no evidence");
      else expect(outcome.printed).toContain(`no evidence for the compiler: ${doubt}`);
    });
  }

  test("2 for a file without a function to call", async () => {
    const file = join(scratch, "nothing.ts");
    writeFileSync(file, "export function other(): number { return 1; }\n");
    expect(await run(["--file", file])).toMatchObject({ status: 2, printed: expect.stringContaining("has nothing to compare") });
  });

  test("2 on a machine that cannot build, and no program has a report", async () => {
    const out = join(scratch, "nocargo");
    const spy = spyOn(Bun, "which").mockReturnValue(null);
    try {
      const { status, printed } = await run(["--count", "3", "--stage", "native", "--out", out]);
      expect(status).toBe(2);
      expect(printed).toStartWith("no program can be built on this machine: cargo is not installed");
      expect(readdirSync(out)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

test("each seed of the run has its own program", async () => {
  const out = join(scratch, "seeds");
  await runWith(EQUAL, ["--seed", "40", "--count", "103", "--out", out]);
  const seeds = readFileSync(join(out, "verdicts-40.jsonl"), "utf8").trim().split("\n").map((line): unknown => (JSON.parse(line) as { readonly seed: unknown }).seed);
  expect(seeds).toEqual(Array.from({ length: 103 }, (_, i) => 40 + i));
});
