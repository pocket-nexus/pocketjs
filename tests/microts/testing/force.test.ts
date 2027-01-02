// Forced forms in the conformance command and in the fuzzer: each program is compiled with the
// choices of the compiler and again with the forms, and a difference names them.
import { describe, expect, test } from "bun:test";
import type { ForceName } from "../../../microts/compiler/driver/force.ts";
import { forceNames, type ForceSet, forceText } from "../../../microts/compiler/driver/force.ts";
import { CaseFormatError, loadCase, parseHeadlessEntry } from "../../../microts/compiler/testing/cases.ts";
import { formatReport, runSuite } from "../../../microts/compiler/testing/conformance.ts";
import { dumpSuite } from "../../../microts/compiler/testing/dump.ts";
import { ForceArgsError, parseForceSet, randomForceSets, takeForceArgs } from "../../../microts/compiler/testing/force-args.ts";
import { main as fuzzMain } from "../../../microts/compiler/testing/fuzz/main.ts";
import { jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { Judge } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { type Verdict, withForced } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { causeOf, reportText } from "../../../microts/compiler/testing/fuzz/report.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { interpRunner } from "../../../microts/compiler/testing/interp.ts";
import { parseObservation } from "../../../microts/compiler/testing/observation.ts";
import { nativeCorpusRunner } from "../../../microts/compiler/testing/native-corpus.ts";
import { type CaseOutcome, type CaseRunner, inProcessRunner, type RunnerName } from "../../../microts/compiler/testing/runner.ts";
import { CORE_SUITE, temporarySuite } from "./conformance-fixtures.ts";

const NUMBERS: ForceSet = new Set<ForceName>(["numbers.f64"]);
const STATE: ForceSet = new Set<ForceName>(["state.scope"]);

describe("the arguments", () => {
  const setsOf = (...args: readonly string[]) => takeForceArgs(args).sets.map(forceText);

  test("sets of names, and the arguments that are left", () => {
    expect(setsOf("--force", "state.scope, numbers.f64", "--force=dyn.tree")).toEqual(["numbers.f64,state.scope", "dyn.tree"]);
    expect(setsOf("--force", "dyn.tree,state.scope", "--force", "state.scope,dyn.tree")).toEqual(["state.scope,dyn.tree"]);
    expect(takeForceArgs(["core", "--force", "dyn.tree", "--case", "a", "--force-random", "7", "2", "--runner", "interp"]).rest).toEqual(["core", "--case", "a", "--runner", "interp"]);
    expect(setsOf("core")).toEqual([]);
  });

  test("random sets depend on the seed alone, differ and are not empty", () => {
    const drawn = (seed: number, count: number) => randomForceSets(seed, count).map(forceText);
    expect(drawn(3, 40)).toEqual(drawn(3, 40));
    expect(drawn(3, 40).slice(0, 5)).toEqual(drawn(3, 5));
    expect(drawn(3, 5)).not.toEqual(drawn(4, 5));
    expect(new Set(drawn(1, 500)).size).toBe(500);
    expect(drawn(1, 500)).not.toContain("");
    const sizes = new Set(randomForceSets(1, 500).map((set) => set.size));
    expect([...sizes].sort((a, b) => a - b)).toEqual(forceNames().map((_, i) => i + 1));
    expect(setsOf("--force-random", "3", "5")).toEqual(drawn(3, 5));
  });

  test("mistakes", () => {
    const wrong: readonly (readonly [args: readonly string[], message: string])[] = [
      [["--force", "numbers.f32"], 'unknown name "numbers.f32"; the names are numbers.f64, state.scope'],
      [["--force", "toString"], 'unknown name "toString"'],
      [["--force"], "at least one of"],
      [["--force", ","], "at least one of"],
      [["--force-random"], "the seed is missing"],
      [["--force-random", "1"], "the count is missing"],
      [["--force-random", "1", "0"], 'the count is "0"'],
      [["--force-random", "1", "--case"], 'the count is "--case"'],
      [["--force-random", "1", String(2 ** 30)], "there are fewer than"],
    ];
    for (const [args, message] of wrong) {
      expect(() => takeForceArgs(args)).toThrow(ForceArgsError);
      expect(() => takeForceArgs(args)).toThrow(message);
    }
    expect(() => parseForceSet("")).toThrow(ForceArgsError);
  });
});

describe("the marker of a case that is not forced", () => {
  const body = "export function case_a() {}";
  const markerOf = (text: string) => parseHeadlessEntry("main.ts", text).notForced;

  test("at the head of the entry", () => {
    expect(markerOf(body)).toBeUndefined();
    expect(markerOf(`// @not-forced: counts slots\n${body}`)).toEqual({ names: null, reason: "counts slots" });
    expect(markerOf(`// Slots.\n// @not-forced state.scope, dyn.tree: counts: slots\n\nimport "./a.ts";\n${body}`)).toEqual({ names: new Set(["state.scope", "dyn.tree"]), reason: "counts: slots" });
    // The marker of the function below is its own.
    expect(parseHeadlessEntry("main.ts", `// @not-forced: a\n// @differs: b\n${body}`)).toMatchObject({ notForced: { reason: "a" }, functions: [{ marker: { kind: "differs", reason: "b" } }] });
  });

  test("mistakes", () => {
    const wrong: readonly (readonly [text: string, message: string])[] = [
      [`// @not-forced\n${body}`, "must give a reason"],
      [`// @not-forced state.scope\n${body}`, "must give a reason"],
      [`// @not-forced state.scope:\n${body}`, "must give a reason"],
      [`// @not-forced state.scopes: a\n${body}`, 'unknown name "state.scopes"'],
      [`// @not-forced: a\n// @not-forced: b\n${body}`, "one marker @not-forced"],
      [`const a = 1;\n// @not-forced: a\n${body}`, "main.ts:2:1: the marker @not-forced is about the whole case and stands before the first statement"],
      [`import "./a.ts";\n// @not-forced state.scope: a\nconst b = 1;\n${body}`, "stands before the first statement"],
      [`${body}\n// @not-forced: a\n`, "stands before the first statement"],
      [`${body} // @not-forced: a`, "stands before the first statement"],
      ["export function case_a() {\n  // @not-forced: a\n}", "stands before the first statement"],
      [`const a = [\n  1, // @not-forced: a\n];\n${body}`, "stands before the first statement"],
      [`const a = 1;\n// @not-forced: a\n\n${body}`, "stands before the first statement"],
      [`// @not-forced: a\n${body}\n// @not-forced: b\n`, "main.ts:3:1: the marker"],
      [`/* @not-forced: a */\n${body}`, "is a comment line of its own"],
      [`/**\n * Slots.\n * @not-forced: a\n */\n${body}`, "is a comment line of its own"],
      [`/// @not-forced: a\n${body}`, "is a comment line of its own"],
      [`// @not-forcedstate.scope: a\n${body}`, "a space or a colon follows the marker"],
      [`// @not-forced, state.scope: a\n${body}`, "a space or a colon follows the marker"],
    ];
    for (const [text, message] of wrong) {
      expect(() => markerOf(text)).toThrow(CaseFormatError);
      expect(() => markerOf(text)).toThrow(message);
    }
  });
});

describe("text that is no marker", () => {
  test("in a string, in a template and inside a sentence", () => {
    const text = `// See the marker @not-forced: it exempts a case.
export const a = "// @not-forced: a";
export const b = \`
// @not-forced: \${a}
\`;
export const c = /[/]/.test("// @not-forced: a");
export function case_a() {}`;
    expect(parseHeadlessEntry("main.ts", text).notForced).toBeUndefined();
  });

  test("a module of the case beside its entry has no marker", () => {
    const suite = temporarySuite({ "a/main.ts": 'import "./b.ts";\nexport function case_a() {}', "a/b.ts": "// @not-forced: a\nexport const b = 1;" });
    try {
      expect(() => loadCase(`${suite.directory}/a`)).toThrow("b.ts:1:1: the marker @not-forced is about the whole case and stands before the first statement of its entry");
    } finally {
      suite.remove();
    }
  });
});

describe("the conformance suite", () => {
  const files = {
    "cost/main.ts": "// @not-forced state.scope: counts slots\nexport function case_x() {}",
    "plain/main.ts": "export function case_x() {}\n// @native-only: wraps\nexport function case_y() {}",
  };
  /** A runner that gives each case the lines. */
  const fixed = (name: RunnerName, lines: readonly string[], force?: ForceSet): CaseRunner => ({
    ...inProcessRunner(name, (): CaseOutcome => ({ kind: "observed", observations: lines.flatMap((line) => parseObservation(line) ?? []) })),
    ...(force === undefined ? {} : { force }),
  });
  const reportOf = async (...runners: readonly CaseRunner[]) => {
    const suite = temporarySuite(files);
    try {
      return await runSuite(suite.directory, runners);
    } finally {
      suite.remove();
    }
  };
  const X = ["result case_x 1"];
  const Y = [...X, "result case_y 1"];

  test("a forced run is compared with the guest, and a difference names the set", async () => {
    const report = await reportOf(fixed("guest", X), fixed("interp", Y), fixed("interp", ["result case_x 2", "result case_y 1"], NUMBERS), fixed("native", Y, NUMBERS));
    expect(report.runners).toEqual(["guest", "interp", "interp --force numbers.f64", "native --force numbers.f64"]);
    expect(report.cases[1]?.mismatches.map(({ fn, expected, actual }) => `${fn}: ${expected}, ${actual}`)).toEqual(["case_x: guest, interp --force numbers.f64"]);
    expect(formatReport(report)).toContain("  case_x: - guest, + interp --force numbers.f64\n    - result case_x 1\n    + result case_x 2\n");
  });

  test("a function the guest does not run is compared with the run without forced forms", async () => {
    // The order of the runners does not decide which one is expected.
    const report = await reportOf(fixed("native", [...X, "result case_y 2"], STATE), fixed("native", Y), fixed("guest", X));
    expect(report.cases[1]?.mismatches.map(({ fn, expected, actual }) => `${fn}: ${expected}, ${actual}`)).toEqual(["case_y: native, native --force state.scope"]);
  });

  test("a marked case is left out for the sets that have one of its names", async () => {
    const wrong = ["result case_x 2"];
    const both: ForceSet = new Set([...NUMBERS, ...STATE]);
    const report = await reportOf(fixed("guest", X), fixed("interp", X), fixed("interp", wrong, both), fixed("interp", X, NUMBERS));
    const [cost, plain] = report.cases;
    expect([cost?.status, plain?.status]).toEqual(["passed", "failed"]);
    expect(cost?.outcomes.get("interp --force numbers.f64,state.scope")).toEqual({ kind: "skipped", reason: "not forced with state.scope: counts slots" });
    expect(cost?.outcomes.get("interp --force numbers.f64")?.kind).toBe("observed");
    expect(formatReport(report)).toContain("passed cost\n  interp --force numbers.f64,state.scope: not forced with state.scope: counts slots\n");
  });

  test("a marker without names leaves the case out for every set", async () => {
    const suite = temporarySuite({ "cost/main.ts": "// @not-forced: counts slots\nexport function case_x() {}" });
    try {
      const { cases: [cost] } = await runSuite(suite.directory, [fixed("guest", X), fixed("interp", X), fixed("interp", ["result case_x 2"], STATE)]);
      expect([cost?.status, cost?.outcomes.get("interp --force state.scope")]).toEqual(["passed", { kind: "skipped", reason: "not forced: counts slots" }]);
    } finally {
      suite.remove();
    }
  });

  test("the compiler gets the set", async () => {
    const cases = ["strings"];
    const report = await runSuite(CORE_SUITE, [guestRunner(), interpRunner({ force: NUMBERS }), interpRunner({ phase: "owned", force: NUMBERS })], { cases });
    expect(formatReport(report)).toBe("passed strings\ncore on guest, interp --force numbers.f64, interp-owned --force numbers.f64: 1 passed, 0 failed, 0 skipped\n");
    const unknown: ForceSet = new Set(JSON.parse('["numbers.f32"]'));
    for (const runner of [interpRunner({ force: unknown }), interpRunner({ phase: "owned", force: unknown }), nativeCorpusRunner({ force: unknown })]) {
      const refused = await runSuite(CORE_SUITE, [runner], { cases });
      expect(refused.cases[0]?.failures[0]).toContain('force has the unknown name "numbers.f32"');
    }
    const suite = temporarySuite(files);
    try {
      const [dumped] = dumpSuite(suite.directory, { phase: "built", out: `${suite.directory}/out`, cases: ["plain"], force: unknown });
      expect(dumped?.failure).toContain("MT0004");
    } finally {
      suite.remove();
    }
  }, 30_000);
});

describe("the conformance command", () => {
  const command = (...args: readonly string[]) => {
    const script = new URL("../../../microts/compiler/testing/conformance.ts", import.meta.url).pathname;
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };

  test("each compiler runner runs without and with the forms", () => {
    const { exitCode, stdout } = command("--runner", "guest,interp", "--case", "strings", "--force", "numbers.f64", "--force-random", "1", "1");
    const [random] = randomForceSets(1, 1).map(forceText);
    expect(stdout).toBe(`passed strings\ncore on guest, interp, interp --force numbers.f64, interp --force ${random}: 1 passed, 0 failed, 0 skipped\n`);
    expect(exitCode).toBe(0);
  }, 30_000);

  test("mistakes", () => {
    for (const [args, message] of [
      [["--runner", "interp", "--force", "numbers.f32"], 'unknown name "numbers.f32"'],
      [["--force", "numbers.f64"], "--force needs a runner of the compiler"],
      [["dump", "--phase", "built", "--out", "x", "--force", "numbers.f64", "--force", "dyn.tree"], "dump takes one set"],
    ] as const) {
      expect(command(...args)).toMatchObject({ exitCode: 2, stderr: expect.stringContaining(message) });
    }
  }, 30_000);
});

describe("the fuzzer", () => {
  const equal: Verdict = { kind: "equal", trapped: false };
  const different: Verdict = { kind: "defect", class: "different", stage: "owned", detail: "JavaScript: 1\ncompiled: 2" };

  test("the verdict on a program that was compiled again", () => {
    expect(withForced(equal, { kind: "equal", trapped: false }, NUMBERS)).toBe(equal);
    expect(withForced(equal, { kind: "excluded", reason: "no end" }, NUMBERS)).toBe(equal);
    expect(causeOf(withForced(equal, different, NUMBERS))).toBe("different at owned --force numbers.f64");
    const rejected = withForced(equal, { kind: "rejected", code: "MT7030", message: "`a1` is written", rendered: "main.ts:1:1" }, STATE);
    expect(rejected).toMatchObject({ kind: "defect", class: "rejected", force: "state.scope" });
    expect(causeOf(rejected)).toBe("rejected at built --force state.scope: MT7030 `…` is written ");
  });

  test("the report has the command with the forms", () => {
    const verdict = withForced(equal, different, NUMBERS);
    if (verdict.kind !== "defect") throw new Error("a difference is a defect");
    const text = reportText({ class: verdict.class, source: "", verdict, isReduced: true, seed: 1, profile: "calls", file: "a.ts" });
    expect(text).toContain("--file a.ts --stage owned --force numbers.f64\n");
    expect(text).toContain("with the forced forms `numbers.f64` and not without them");
  });

  test("a program without a defect is judged again for each set", async () => {
    const jobs = [
      "export function case_a(): string { return \"a\"; }",
      "export const same = (a: string[], b: string[]): string => `${[a].indexOf(b)}`;\nexport function case_a(): number { return \"a\"; }",
      "export function case_a(): boolean { return true; }",
      // Rejected with the choices of the compiler too, which is no defect of a form.
      "export function case_a(): boolean { const a = [1]; const b = [1]; return a === b; }",
    ].map(jobOfSource);
    using judge = new Judge({ stage: "owned", timeoutMs: 10_000, force: [NUMBERS, STATE] });
    expect((await judge.all(jobs)).map(({ kind }) => kind)).toEqual(["equal", "ill-typed", "equal", "rejected"]);
    // The judging process checks the names as every session does.
    using refused = new Judge({ stage: "built", timeoutMs: 10_000, force: [new Set(JSON.parse('["numbers.f32"]'))] });
    expect((await refused.all(jobs.slice(0, 1))).map(causeOf)).toEqual([expect.stringMatching(/^rejected at built --force .*: MT0004 force has the unknown name/)]);
  }, 30_000);

  test("the command refuses an unknown name", async () => {
    await expect(fuzzMain(["--count", "1", "--force", "numbers.f32"])).rejects.toThrow('unknown name "numbers.f32"');
  });
});
