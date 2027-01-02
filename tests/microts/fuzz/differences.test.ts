// A compiled program that does something else than the guest. The guest of a job here runs
// another program than the compiler gets, which stands for a defect of the compiler.

import { describe, expect, spyOn, test } from "bun:test";
import { frontendStage } from "../../../microts/compiler/driver/stages-front.ts";
import { emitStage, mirStagesFrom, type MirUnit } from "../../../microts/compiler/driver/stages-mir.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { type Job, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { Judge } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { BuildError, judgeNative, NativeJudge } from "../../../microts/compiler/testing/fuzz/native-batch.ts";
import { judge, type Stage, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { causeKey, causeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";

const PRELUDE = `import type { i32 } from "@pocketjs/framework/solid/std";
interface P { n: i32; next: P | null }
const xs: i32[] = [7];
let end: i32 = 9;
`;
const program = (body: string, type = "i32"): Job => jobOfSource(`${PRELUDE}export function case_a(): ${type} { ${body} }\nexport function case_b(): i32 { return 5; }`);
/** The compiler gets one body, and the guest runs the other one. */
const differing = (compiled: string, guest: string, type?: string): Job => ({ ...program(compiled, type), guest: program(guest, type).guest });

const ENDLESS = "while (end > 0) end = 9; return end;";
const EQUAL: Verdict = { kind: "equal", trapped: false };

const JOBS = {
  same: program("return xs[0]!;"),
  value: differing("return 1;", "return 2;"),
  noTrap: differing("return 1;", "return xs[3]!;"),
  trap: differing("return xs[3]!;", "return 1;"),
  /** A value that is computed and not used is checked too. */
  unusedCheck: differing("xs[0]!; return 1;", "xs[3]!; return 1;"),
  unusedTrap: differing("xs[3]!; return 1;", "xs[0]!; return 1;"),
  endless: differing(ENDLESS, "return 1;"),
  deep: differing("const f = (n: i32): i32 => (n > 0 ? f(n) + 1 : 0); return f(end);", "return 1;"),
  /** A result that contains itself has no text, so a compiled program that gives one has made a copy. */
  copied: differing("const p: P = { n: 1, next: null }; return { n: 2, next: p };", "const p: P = { n: 1, next: null }; p.next = p; return p;", "P"),
} as const;
type Name = keyof typeof JOBS;

const FOUND: Readonly<Record<Exclude<Name, "same">, string>> = {
  value: "different",
  noTrap: "trap: the compiled program does not trap",
  trap: "trap: the compiled program traps, assert-present",
  unusedCheck: "trap: the compiled program does not trap",
  unusedTrap: "trap: the compiled program traps, assert-present",
  endless: "different: no end",
  deep: "different: no end",
  copied: "different: cycle",
};
/** `different at built: cycle` for `different: cycle`. */
const at = (stage: Stage, found: string): string => found.replace(/^\w+/, `$& at ${stage}`);

describe("the judge finds what the interpreter does and the guest does not", () => {
  const names = Object.keys(JOBS) as Name[];
  const batch = new Batch(names.map((name) => JOBS[name].source));
  const verdictOf = (name: Name): Verdict => judge(batch, names.indexOf(name), JOBS[name], "owned");

  test("same", () => expect(verdictOf("same")).toEqual(EQUAL));
  for (const [name, found] of Object.entries(FOUND) as [Exclude<Name, "same">, string][]) {
    test(name, () => expect(causeKey(verdictOf(name))).toBe(at("built", found)));
  }
  test("the detail has both lines", () => {
    expect(verdictOf("value")).toMatchObject({ detail: "JavaScript: result case_a 2\ncompiled:   result case_a 1" });
    expect(verdictOf("endless")).toMatchObject({ detail: expect.stringContaining("the compiled program does not end: more steps than the ") });
    expect(verdictOf("deep")).toMatchObject({ detail: "the compiled program does not end: more nested calls than the 1 of the guest" });
  });
});

describe("the stages of the compiler that a judgement takes", () => {
  const batch = new Batch([JOBS.same.source, program(ENDLESS).source]);
  const jobs = [JOBS.same, program(ENDLESS)];
  const verdicts = (stage: Stage): readonly string[] => jobs.map((job, i) => causeOf(judge(batch, i, job, stage)));

  test("the emitter, also for a program without an end", () => {
    const spy = spyOn(emitStage, "run").mockImplementation(() => { throw new Error("seeded in emit"); });
    try {
      expect(verdicts("owned")).toEqual(["equal", "excluded: no end"]);
      const crash = expect.stringMatching(/^crash at native: seeded in emit at /);
      expect(verdicts("native")).toEqual([crash, crash]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a pass, with the verifier behind it, also for a program without an end", () => {
    const stage = mirStagesFrom("built").find(({ name }) => name === "simplify");
    if (stage === undefined) throw new Error("no stage simplify");
    const run = stage.run.bind(stage);
    const spy = spyOn(stage, "run").mockImplementation((unit: MirUnit, session) => {
      const done = run(unit, session);
      // No function gives its result.
      for (const { body } of unit.mir.fns) body?.stmts.splice(0);
      return done;
    });
    try {
      expect(verdicts("built")).toEqual(["equal", "excluded: no end"]);
      for (const verdict of jobs.map((job, i) => judge(batch, i, job, "owned"))) {
        expect(verdict).toMatchObject({ kind: "defect", class: "crash", stage: "owned", cause: expect.stringMatching(/^\[[a-z-]+\] at /) });
      }
    } finally {
      spy.mockRestore();
    }
  });

  test("the verifiers of the front half", () => {
    const spy = spyOn(frontendStage, "verify").mockImplementation(() => { throw new Error("seeded in verify"); });
    try {
      // The whole result is too large for the text of a failure.
      const compiled = batch.compile(0);
      expect(compiled.kind === "crashed" ? compiled.error.message : compiled.kind).toBe("seeded in verify");
    } finally {
      spy.mockRestore();
    }
  });
});

describe.skipIf(cargoPath() === undefined)("the build and the native run", () => {
  /** The judge has found all of them equal. */
  const found = async (jobs: readonly Job[], runMs?: number): Promise<readonly string[]> =>
    (await judgeNative(jobs, jobs.map(() => EQUAL), [], null, runMs)).map(causeKey);

  test("find what the guest does not do", async () => {
    const names = (Object.keys(JOBS) as Name[]).filter((name) => name !== "copied");
    const expected = names.map((name) => {
      if (name === "same") return "equal";
      // The runtime crate has words of its own for a trap, and a stack that is used up is one.
      if (name === "trap" || name === "unusedTrap") return expect.stringMatching(/^trap at native: the compiled program traps, /);
      return name === "deep" ? expect.stringMatching(/^trap at native: the compiled program traps, recursion limit/) : at("native", FOUND[name]);
    });
    expect(await found(names.map((name) => JOBS[name]), 1000)).toEqual(expected);
  }, 60_000);

  const emit = emitStage.run.bind(emitStage);
  /** Puts Rust text into each module with the text. */
  const emitAlso = (text: string, rust: string) =>
    spyOn(emitStage, "run").mockImplementation((input, session) => {
      const unit = emit(input, session);
      return unit === null || !unit.module.text.includes(text) ? unit : { ...unit, module: { ...unit.module, text: `${unit.module.text}\n${rust}\n` } };
    });

  test("an error of rustc is a defect of its program, also of one that does not run", async () => {
    const marked = program("console.log(\"mark\"); return 1;");
    const endless = program(`console.log("mark"); ${ENDLESS}`);
    const spy = emitAlso("mark", "fn broken() -> i32 { \"text\" }");
    try {
      const verdicts = await judgeNative([JOBS.same, marked, endless], [EQUAL, EQUAL, { kind: "excluded", reason: "no end" }]);
      const refused = { kind: "defect", class: "crash", stage: "native", detail: expect.stringContaining("mismatched types"), cause: expect.stringContaining("mismatched types") };
      expect(verdicts).toEqual([EQUAL, expect.objectContaining(refused), expect.objectContaining(refused)]);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  test("a program without an end is built and not run", async () => {
    const started = performance.now();
    expect(await judgeNative([program(ENDLESS)], [{ kind: "excluded", reason: "no end" }])).toEqual([{ kind: "excluded", reason: "no end" }]);
    // A run has 20 seconds.
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});

describe("a machine that cannot build", () => {
  const without = async (run: () => Promise<unknown>): Promise<unknown> => {
    const spy = spyOn(Bun, "which").mockReturnValue(null);
    try {
      return await run().then(() => "no error", (error: unknown) => error);
    } finally {
      spy.mockRestore();
    }
  };

  test("gives no verdict on a program", async () => {
    using judging = new Judge({ stage: "native", timeoutMs: 10_000 });
    expect(await without(() => Array.fromAsync(new NativeJudge(judging).run([JOBS.same])))).toBeInstanceOf(BuildError);
    // Cargo is gone after the first batch.
    for (const jobs of [[JOBS.same], [JOBS.same, JOBS.value]]) {
      expect(await without(() => judgeNative(jobs, jobs.map(() => EQUAL)))).toBeInstanceOf(BuildError);
    }
  });
});
