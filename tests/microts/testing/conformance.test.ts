import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { discoverSuite } from "../../../microts/compiler/testing/cases.ts";
import { diffObservations, formatReport, runSuite } from "../../../microts/compiler/testing/conformance.ts";
import type { SuiteOptions, SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { parseObservation } from "../../../microts/compiler/testing/observation.ts";
import type { Observation } from "../../../microts/compiler/testing/observation.ts";
import { inProcessRunner } from "../../../microts/compiler/testing/runner.ts";
import type { CaseOutcome, CaseRunner, RunnerName } from "../../../microts/compiler/testing/runner.ts";
import { CORE_SUITE, temporarySuite } from "./conformance-fixtures.ts";

const TIMEOUT = 60_000;

const suite = temporarySuite({
  "a/main.ts": `
    export function case_x() {}
    // @native-only: wraps
    export function case_wrap() {}
    // @differs: f32
    export function case_f32() {}
  `,
  "b/main.ts": "export function case_y() {}",
  "view/App.vue": "<template />",
});
afterAll(() => suite.remove());

function observations(...lines: readonly string[]): readonly Observation[] {
  return lines.map((line) => {
    const observation = parseObservation(line);
    if (observation === undefined) throw new Error(`not an observation: ${line}`);
    return observation;
  });
}

/** A runner that gives the listed lines for each case. */
function fixed(name: RunnerName, byCase: Readonly<Record<string, readonly string[] | CaseOutcome>>): CaseRunner {
  return inProcessRunner(name, (testCase) => {
    const given = byCase[testCase.name] ?? [];
    return "kind" in given ? given : { kind: "observed", observations: observations(...given) };
  });
}

const run = (runners: readonly CaseRunner[], options?: SuiteOptions): Promise<SuiteReport> => runSuite(suite.directory, runners, options);

const SAME = ["result case_x 1", "result case_f32 0.1"];
const NATIVE = ["result case_x 1", "result case_wrap -2", "result case_f32 0.10000000149011612"];

describe("runSuite", () => {
  test("equal observations pass, and markers exempt a function from the guest only", async () => {
    const report = await run([fixed("guest", { a: SAME }), fixed("interp", { a: NATIVE }), fixed("native", { a: NATIVE })]);
    expect(report.ok).toBe(true);
    expect(report.cases.map(({ name, status }) => `${name} ${status}`)).toEqual(["a passed", "b passed", "view skipped"]);
    expect(report.cases[0]?.outcomes.get("guest")).toMatchObject({ kind: "observed", observations: { length: 2 } });
  });

  test("marked functions are compared between interpreter and native", async () => {
    const wrong = ["result case_x 1", "result case_wrap 2", "result case_f32 0.1"];
    const report = await run([fixed("native", { a: wrong }), fixed("guest", { a: SAME }), fixed("interp", { a: NATIVE })]);
    expect(report.ok).toBe(false);
    expect(report.cases[0]?.mismatches.map(({ fn, expected, actual }) => `${fn} ${expected} ${actual}`)).toEqual([
      "case_wrap interp native",
      "case_f32 interp native",
    ]);
  });

  test("both phases of the interpreter take part, the earlier one as the reference of marked functions", async () => {
    const wrong = ["result case_x 1", "result case_wrap 2", "result case_f32 0.10000000149011612"];
    const report = await run([fixed("interp-owned", { a: wrong }), fixed("interp", { a: NATIVE }), fixed("guest", { a: SAME })]);
    expect(report.cases[0]?.mismatches.map(({ fn, expected, actual }) => `${fn} ${expected} ${actual}`)).toEqual(["case_wrap interp interp-owned"]);
  });

  test("the guest is the reference for both other runners", async () => {
    const report = await run([fixed("guest", { b: ["result case_y 1"] }), fixed("interp", { b: ["result case_y 2"] }), fixed("native", { b: [] })]);
    expect(report.cases[1]?.mismatches).toEqual([
      {
        fn: "case_y",
        expected: "guest",
        actual: "interp",
        diff: [
          { kind: "removed", text: "result case_y 1" },
          { kind: "added", text: "result case_y 2" },
        ],
      },
      { fn: "case_y", expected: "guest", actual: "native", diff: [{ kind: "removed", text: "result case_y 1" }] },
    ]);
  });

  test("observations of the module initialisers are compared", async () => {
    const report = await run([fixed("guest", { b: ['log init "x"'] }), fixed("native", { b: [] })]);
    expect(report.cases[1]?.mismatches.map(({ fn }) => fn)).toEqual(["init"]);
  });

  test("trap messages may differ", async () => {
    const report = await run([fixed("guest", { b: ['trap case_y "js"'] }), fixed("native", { b: ['trap case_y "rust"'] })]);
    expect(report.ok).toBe(true);
  });

  test("a runner failure fails the case and leaves the other runners compared", async () => {
    const report = await run([
      fixed("guest", { b: { kind: "failed", message: "no end", observations: [] } }),
      fixed("interp", { b: ["result case_y 1"] }),
      fixed("native", { b: ["result case_y 2"] }),
    ]);
    expect(report.cases[1]).toMatchObject({ status: "failed", failures: ["guest: no end"], mismatches: [{ expected: "interp", actual: "native" }] });
  });

  test("a runner that throws fails its cases and keeps the results of the others", async () => {
    const throws: CaseRunner = {
      name: "interp",
      run: () => Promise.reject(new Error("invariant broken")),
    };
    const report = await run([fixed("guest", { b: ["result case_y 1"] }), throws], { cases: ["b"] });
    expect(report.cases[0]).toMatchObject({ status: "failed", failures: [expect.stringContaining("invariant broken")] });
    expect(report.cases[0]?.outcomes.get("guest")?.kind).toBe("observed");
  });

  test("an exception in an in-process runner fails that case only", async () => {
    const runner = inProcessRunner("interp", async ({ name }) => {
      if (name === "a") throw new Error("invariant broken");
      return { kind: "observed", observations: observations("result case_y 1") };
    });
    const report = await run([fixed("guest", { a: SAME, b: ["result case_y 1"] }), runner]);
    expect(report.cases.map(({ name, status }) => `${name} ${status}`)).toEqual(["a failed", "b passed", "view skipped"]);
    expect(report.cases[0]?.failures).toEqual([expect.stringContaining("invariant broken")]);
    expect(report.cases[0]?.outcomes.get("interp")).toMatchObject({ kind: "failed", observations: [] });

    const sync = inProcessRunner("interp", () => {
      throw "not an error object";
    });
    const outcomes = await sync.run(discoverSuite(suite.directory).cases.filter(({ kind }) => kind === "headless"));
    expect([...outcomes.values()].map((outcome) => outcome.kind === "failed" && outcome.message)).toEqual(["not an error object", "not an error object"]);
  });

  test("a pending case fails on the compiler and runs on the guest", async () => {
    const listed = temporarySuite({
      "a/main.ts": "export function case_x() {}",
      "pending.json": '{ "a": "MT2004: no dispatch" }',
    });
    const refused = (name: RunnerName) => fixed(name, { a: { kind: "failed", message: "error[MT2004]", observations: [] } });
    const ran = (name: RunnerName, line = "result case_x 1") => fixed(name, { a: [line] });
    try {
      const report = (...runners: readonly CaseRunner[]) => runSuite(listed.directory, runners);
      const still = await report(ran("guest"), refused("interp"), refused("native"));
      expect(still).toMatchObject({ ok: true, cases: [{ status: "pending", pending: "MT2004: no dispatch", failures: [] }] });
      expect(formatReport(still)).toContain("pending a\n  MT2004: no dispatch\n");
      expect(formatReport(still)).toEndWith("on guest, interp, native: 0 passed, 0 failed, 0 skipped, 1 pending\n");

      expect(await report(ran("guest"))).toMatchObject({ ok: true, cases: [{ status: "passed" }] });
      expect(await report(refused("guest"), refused("interp"))).toMatchObject({ ok: false, cases: [{ status: "failed" }] });
      expect(await report(ran("guest"), refused("interp"), ran("native"))).toMatchObject({
        ok: false,
        cases: [{ status: "failed", failures: ["native: the case runs, so it must be removed from the pending list"] }],
      });
      // A wrong result is shown next to the demand to take the case off the list.
      const wrong = await report(ran("guest"), ran("interp", "result case_x 2"));
      expect(wrong.cases[0]).toMatchObject({ status: "failed", mismatches: [{ fn: "case_x" }] });
    } finally {
      listed.remove();
    }
  });

  test("a suite without cases is not a success", async () => {
    const empty = temporarySuite();
    try {
      expect(await runSuite(empty.directory, [fixed("guest", {})])).toMatchObject({ ok: false, cases: [] });
    } finally {
      empty.remove();
    }
  });

  test("case selection, unknown names and malformed cases", async () => {
    const seen: string[] = [];
    const runner = inProcessRunner("guest", ({ name }) => (seen.push(name), { kind: "observed", observations: [] }));
    const report = await run([runner], { cases: ["b", "nope"] });
    expect(seen).toEqual(["b"]);
    expect(report.cases.map(({ name, status, failures }) => [name, status, ...failures])).toEqual([
      ["b", "passed"],
      ["nope", "failed", 'the suite has no case "nope"'],
    ]);

    const malformed = temporarySuite({ "c/main.ts": "export {};" });
    try {
      const { ok, cases } = await runSuite(malformed.directory, [runner]);
      expect(ok).toBe(false);
      expect(cases[0]?.failures[0]).toContain("the entry exports no function");
    } finally {
      malformed.remove();
    }
  });
});

describe("diff and report", () => {
  test("lines are aligned around insertions and deletions", () => {
    const expected = observations('log case_x "a"', 'log case_x "b"', 'log case_x "c"', "result case_x 1");
    const actual = observations('log case_x "b"', 'log case_x "c"', 'log case_x "d"', "result case_x 1");
    expect(diffObservations(expected, actual).map(({ kind, text }) => `${kind} ${text}`)).toEqual([
      'removed log case_x "a"',
      'same log case_x "b"',
      'same log case_x "c"',
      'added log case_x "d"',
      "same result case_x 1",
    ]);
  });

  test("long outputs are compared in bounded memory", () => {
    const logs = (count: number, text: (i: number) => string): readonly Observation[] =>
      Array.from({ length: count }, (_, i) => ({ kind: "log", fn: "case_x", text: text(i) }));
    const count = ({ expected, actual }: { readonly expected: readonly Observation[]; readonly actual: readonly Observation[] }) => {
      const kinds = { same: 0, removed: 0, added: 0 };
      for (const { kind } of diffObservations(expected, actual)) kinds[kind]++;
      return kinds;
    };
    const expected = logs(100_000, String);
    expect(count({ expected, actual: logs(100_000, (i) => (i === 50_000 ? "x" : String(i))) })).toEqual({ same: 99_999, removed: 1, added: 1 });
    expect(count({ expected, actual: logs(100_001, (i) => `x${i}`) })).toEqual({ same: 0, removed: 100_000, added: 100_001 });
  });

  test("the text of a report", async () => {
    const guest = fixed("guest", { a: SAME, b: ['log case_y "n 1"', "result case_y {a:1,b:2}"] });
    const native = fixed("native", {
      a: { kind: "failed", message: "error[E0308]: mismatched types\n --> src/case_a.rs:1:1", observations: [] },
      b: ['log case_y "n 1"', "result case_y {a:1,b:3}"],
    });
    expect(formatReport(await run([guest, native]))).toBe(
      [
        "failed a",
        "  native: error[E0308]: mismatched types",
        "   --> src/case_a.rs:1:1",
        "failed b",
        "  case_y: - guest, + native",
        '      log case_y "n 1"',
        "    - result case_y {a:1,b:2}",
        "    + result case_y {a:1,b:3}",
        "skipped view",
        "  guest: the guest runner does not mount components yet",
        "  native: the native runner does not mount components yet",
        `${suite.directory.slice(suite.directory.lastIndexOf("/") + 1)} on guest, native: 0 passed, 2 failed, 1 skipped`,
        "",
      ].join("\n"),
    );
  });
});

describe("the core suite", () => {
  test("every case runs on the guest", async () => {
    const report = await runSuite(CORE_SUITE, [guestRunner()]);
    expect(report.cases.flatMap(({ name, failures }) => failures.map((failure) => `${name}: ${failure}`))).toEqual([]);
    expect(report.ok).toBe(true);
  }, TIMEOUT);
});

describe("command line", () => {
  const command = async (...args: readonly string[]): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> => {
    const script = new URL("../../../microts/compiler/testing/conformance.ts", import.meta.url).pathname;
    const child = Bun.spawn([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, stdout, stderr };
  };

  test("prints the observations of a single runner", async () => {
    const { code, stdout } = await command(CORE_SUITE, "--case", "strings");
    expect(stdout).toContain("passed strings\n");
    expect(stdout).toContain("  guest | result case_length 8\n");
    expect(stdout).toEndWith("core on guest: 1 passed, 0 failed, 0 skipped\n");
    expect(code).toBe(0);
  }, TIMEOUT);

  test("exit codes", async () => {
    expect(await command(CORE_SUITE, "--case", "nope")).toMatchObject({ code: 1, stdout: expect.stringContaining('the suite has no case "nope"') });
    expect(await command(CORE_SUITE, "--runner", "guest,jit")).toMatchObject({ code: 2, stderr: expect.stringContaining('unknown runner "jit"') });
    expect(await command(`${CORE_SUITE}/strings/main.ts`)).toMatchObject({ code: 2, stderr: expect.stringContaining("is not a directory") });
    expect(await command(CORE_SUITE, "--nope")).toMatchObject({ code: 2, stderr: expect.stringContaining("usage:") });
    expect(await command("dump", "--out", "x")).toMatchObject({ code: 2, stderr: expect.stringContaining('--phase is "built" or "owned"') });
    expect(await command("dump", "--phase", "built")).toMatchObject({ code: 2, stderr: expect.stringContaining("--out names the directory") });
  }, TIMEOUT);

  test("compares the runners of the compiler on a case of the core suite", async () => {
    const { code, stdout } = await command("--runner", "guest,interp,interp-owned", "--case", "strings");
    expect(stdout).toBe("passed strings\ncore on guest, interp, interp-owned: 1 passed, 0 failed, 0 skipped\n");
    expect(code).toBe(0);
  }, TIMEOUT);

  test("dump writes the MIR of each case and lists the cases that stop before the phase", async () => {
    const mixed = temporarySuite({
      "good/main.ts": "export function case_x(): boolean { return true; }",
      "bad/main.ts": "const list = [true];\nexport function case_x(): boolean { return list.includes(true) && [list].includes(list); }",
    });
    const out = join(mixed.directory, "../dumped");
    try {
      const { code, stdout } = await command("dump", mixed.directory, "--phase", "owned", "--out", out);
      expect(stdout).toStartWith('bad: the compiler stops in the stage "frontend":\n');
      expect(stdout).toEndWith('1 of 2 cases reach the phase "owned"\n');
      expect(code).toBe(0);
      expect(readdirSync(out)).toEqual(["good.mir"]);
      expect(readFileSync(join(out, "good.mir"), "utf8")).toStartWith("mir phase=owned dialect=solid\n");
    } finally {
      rmSync(out, { recursive: true, force: true });
      mixed.remove();
    }
  }, TIMEOUT);
});
