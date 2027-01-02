// A verdict names the stage that shows the defect, and the command of a report shows the
// defect again. The defects are put into the stages by the option for it (seeded.ts).

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mirStagesFrom } from "../../../microts/compiler/driver/stages-mir.ts";
import { bug } from "../../../microts/compiler/support/assert.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { runInterp } from "../../../microts/compiler/testing/fuzz/interp-run.ts";
import { type Job, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { Judge, type Response } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { main } from "../../../microts/compiler/testing/fuzz/main.ts";
import { judgeNative, NativeJudge } from "../../../microts/compiler/testing/fuzz/native-batch.ts";
import { type Activity, judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { causeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
import { parseSeeded } from "../../../microts/compiler/testing/fuzz/seeded.ts";
import { type Stage, STAGES, withNotes } from "../../../microts/compiler/testing/fuzz/stages.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";
import { acceptedSeed } from "./accepted-seed.ts";

/** A program without an answer is waited for twice, so a test with one takes longer than the time it gives a stage. */
const HANG_TEST_MS = 20_000;
const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const parent = join(REPOSITORY, ".pocket-build/microts-fuzz-tests/");
mkdirSync(parent, { recursive: true });
const scratch = mkdtempSync(join(parent, "stages-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ONE = jobOfSource(`export function case_a(): string { return "a"; }`);
const OTHER = jobOfSource(`export function case_a(): string { return "b"; }`);
const PRELUDE = `import type { i32 } from "@pocketjs/framework/solid/std";\n`;

describe("the verdict of the judging process names the stage", () => {
  for (const stage of STAGES) {
    const judged = async (kind: string, timeoutMs: number): Promise<readonly string[]> => {
      using judging = new Judge({ stage: "native", timeoutMs, seeded: parseSeeded(`${stage}:${kind}:"a"`, STAGES) });
      // The job behind the one with the defect gets its own verdict.
      return (await judging.all([OTHER, ONE, OTHER])).map(causeOf);
    };
    const between = (cause: string): readonly string[] => ["equal", cause, "equal"];
    test(`${stage}: a hang`, async () => expect(await judged("hang", 1500)).toEqual(between(`hang at ${stage}`)), HANG_TEST_MS);
    test(`${stage}: an error`, async () => expect(await judged("crash", 10_000)).toEqual(between(`crash at ${stage}: seeded at ${stage} at runSeeded (microts/compiler/testing/fuzz/seeded.ts:N:N)`)));
    test(`${stage}: the end of the process`, async () => expect(await judged("exit", 10_000)).toEqual(between(`crash at ${stage}: the compiling process ended with the code N`)), HANG_TEST_MS);
    if (stage !== "native") test(`${stage}: another value`, async () => expect(await judged("different", 10_000)).toEqual(between(`different at ${stage}`)));
  }

  test("a process that ends for a cause of its own is no defect of the program", async () => {
    const real = Bun.spawn.bind(Bun);
    const line = (response: Response): string => `echo '${JSON.stringify(response)}'`;
    const failing = ["read request", line({ kind: "loaded" }), "read request", line({ kind: "entered", activity: "built" }), "exit 139"].join("; ");
    const spy = spyOn(Bun, "spawn").mockImplementationOnce(() => real(["sh", "-c", failing], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
    try {
      using judging = new Judge({ stage: "built", timeoutMs: 10_000 });
      expect((await judging.all([ONE, OTHER])).map(causeOf)).toEqual(["equal", "equal"]);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("a process that hangs ends when its parent is killed", async () => {
    const file = join(scratch, "hang.ts");
    writeFileSync(file, ONE.source);
    const command = Bun.spawn([process.execPath, "microts/compiler/testing/fuzz/main.ts", "--file", file, "--seeded", "built:hang:", "--timeout", "600000"], { cwd: REPOSITORY, stdout: "ignore", stderr: "pipe" });
    await Bun.sleep(2000);
    expect(command.exitCode).toBeNull();
    command.kill("SIGKILL");
    await command.exited;
    // The judging process has the same error stream, which ends with the last process that holds it.
    expect(await new Response(command.stderr).text()).toBe("");
  }, HANG_TEST_MS);

  test("a defect of a later stage is not seen at an earlier one", async () => {
    using judging = new Judge({ stage: "built", timeoutMs: 10_000, seeded: parseSeeded("owned:crash:", STAGES) });
    expect((await judging.all([ONE])).map(causeOf)).toEqual(["equal"]);
  });
});

describe.skipIf(cargoPath() === undefined)("the build of the native stage", () => {
  test("names an earlier stage that fails in it", async () => {
    const stage = mirStagesFrom("built").find(({ name }) => name === "repr");
    if (stage === undefined) throw new Error("no stage repr");
    const spy = spyOn(stage, "run").mockImplementation(() => bug("seeded in repr"));
    try {
      const [verdict] = await judgeNative([ONE], [{ kind: "equal", trapped: false }]);
      expect(verdict).toMatchObject({ kind: "defect", class: "crash", stage: "owned", detail: expect.stringContaining("seeded in repr") });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("what the guest decides", () => {
  const sources = {
    endless: "let n: i32 = 1;\nexport function case_a(): i32 { while (n > 0) n = 1; return n; }",
    // The compiler gives an error for it, which no run is needed for.
    endlessAndRefused: "interface P { n: i32 }\nexport function case_a(): i32 { const p: P = { n: 1 }; const ps = [p]; while (p.n > 0) p.n = 1; return ps[0]!.n; }",
    doubled: "interface P { n: i32; m: i32 }\nconst t: [P, P[]] = [{ n: 1, m: 1 }, [{ n: 9, m: 5 }]];\nfor (let i: i32 = 0; i < t[1].length; i++) {\n  t[1] = t[1].concat(t[1]);\n}\nexport function case_a(): i32 { return t[1].length; }",
    afterTrap: "const xs: i32[] = [1];\nexport function case_a(): i32 { return 1; }\nexport function case_b(): i32 { return xs[1]!; }\nexport function case_c(): i32 { for (let i: i32 = 0; i < xs.length; i++) xs.push(i); return 1; }",
    trapOfModule: "const xs: i32[] = [];\nconst x: i32 = xs[0]!;\nexport function case_a(): i32 { while (x < 9) {} return x; }",
  };
  const names = Object.keys(sources) as (keyof typeof sources)[];
  const jobs = names.map((name) => jobOfSource(PRELUDE + sources[name]));
  const batch = new Batch(jobs.map(({ source }) => source));
  const at = (name: keyof typeof sources): { readonly index: number; readonly job: Job } => {
    const index = names.indexOf(name);
    const job = jobs[index];
    if (job === undefined) throw new Error(`no source ${name}`);
    return { index, job };
  };
  const judged = (name: keyof typeof sources, stage: Stage): { readonly verdict: Verdict; readonly entered: readonly Activity[] } => {
    const { index, job } = at(name);
    const entered: Activity[] = [];
    return { verdict: judge(batch, index, job, stage, new Set(), { enter: (activity) => void entered.push(activity) }), entered };
  };

  test("a program without an end is compiled up to the stage and not run", () => {
    for (const [i, stage] of STAGES.entries()) {
      for (const name of ["endless", "doubled"] as const) {
        expect(judged(name, stage)).toEqual({ verdict: { kind: "excluded", reason: "no end" }, entered: ["built", "guest", ...STAGES.slice(0, i + 1)] });
      }
      // A diagnostic needs no run.
      expect(judged("endlessAndRefused", stage)).toMatchObject({ verdict: { kind: "rejected", code: "MT7030" }, entered: ["built", "guest", "built"] });
    }
  });

  test("a guest that ends its process says nothing about the compiler", async () => {
    const job = { ...at("endless").job, guest: "function case_a() { process.exit(7); }" };
    using judging = new Judge({ stage: "owned", timeoutMs: 10_000 });
    expect(await judging.all([job, ONE])).toEqual([{ kind: "excluded", reason: "no end" }, { kind: "equal", trapped: false }]);
    // The stages behind it are asked for.
    using seeded = new Judge({ stage: "owned", timeoutMs: 10_000, seeded: parseSeeded("owned:crash:end", STAGES) });
    expect((await seeded.all([{ ...job, source: `${job.source}\n// end` }])).map(causeOf)).toEqual([expect.stringContaining("crash at owned: seeded at owned")]);
  }, HANG_TEST_MS);

  test("the steps of the interpreter bound the memory of an array that is doubled", () => {
    const { index, job } = at("doubled");
    const compiled = batch.compile(index);
    if (compiled.kind !== "accepted") throw new Error("the program is accepted");
    const { types } = compiled.built.unit;
    const mir = withNotes(compiled.built);
    const started = performance.now();
    expect(runInterp(mir, types, job.cases, 2_000_000)).toEqual({ kind: "no end", limit: "steps" });
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("a run ends with the first function that traps", () => {
    expect(judged("afterTrap", "native")).toEqual({ verdict: { kind: "equal", trapped: true }, entered: ["built", "guest", "built", "owned", "native"] });
    expect(judged("trapOfModule", "native").verdict).toEqual({ kind: "equal", trapped: true });
  });

  test.skipIf(cargoPath() === undefined)("also in native code", async () => {
    using judging = new Judge({ stage: "native", timeoutMs: 10_000 });
    const verdicts = await Array.fromAsync(new NativeJudge(judging).run([at("afterTrap").job, at("trapOfModule").job]));
    expect(verdicts).toEqual([{ kind: "equal", trapped: true }, { kind: "equal", trapped: true }]);
  }, 30_000);
});

describe("a report", () => {
  const seed = acceptedSeed();
  const print = spyOn(console, "log").mockImplementation(() => {});
  afterAll(() => print.mockRestore());

  for (const [stage, kind, prefix, cause] of [
    ["built", "crash", "front", /^crash at built: seeded at built/],
    ["owned", "hang", "own", /^hang at owned$/],
    ["native", "different", "back", /^different at native$/],
  ] as const) {
    describe.skipIf(stage === "native" && cargoPath() === undefined)(`of a defect at ${stage}`, () => {
      const out = join(scratch, stage);
      beforeAll(async () => {
        const status = await main(["--seed", String(seed), "--count", "1", "--stage", "native", "--timeout", "2000", "--budget", "1", "--seeded", `${stage}:${kind}:export function`, "--out", out]);
        expect(status).toBe(1);
      }, 60_000);

      test("is named after the area of the stage, and its command shows the defect", async () => {
        const name = `${prefix}-fuzz-${kind}-1`;
        expect(readdirSync(out).sort()).toEqual([`${name}.md`, `${name}.ts`, `verdicts-${seed}.jsonl`]);
        const report = readFileSync(join(out, `${name}.md`), "utf8");
        expect(report).toStartWith(`# ${prefix}-fuzz: ${kind}\n`);
        // The command without the wrapper that bounds its time and memory.
        const command = /^\S*heavy\.sh \d+ (bun .*)$/m.exec(report)?.[1];
        if (command === undefined) throw new Error("the report has no command");
        expect(command).toContain(` --stage ${stage} `);
        const child = Bun.spawn(["sh", "-c", command], { cwd: REPOSITORY, stdout: "pipe", stderr: "inherit" });
        const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
        expect(stdout.split("\n")[0]).toMatch(cause);
        expect(status).toBe(1);
      }, stage === "native" ? 60_000 : HANG_TEST_MS);
    });
  }
});
