// The judgement of one program, and the shrinker with a judge that reads the text.

import { describe, expect, test } from "bun:test";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { describeError } from "../../../microts/compiler/testing/fuzz/crash.ts";
import { type GuestOutcome, runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { type Job, jobOf, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { compareLines, judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { causeKey, causeOf, shapeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
import { shrink } from "../../../microts/compiler/testing/fuzz/shrink.ts";
import { printProgram } from "../../../microts/compiler/testing/fuzz/tree.ts";

const PRELUDE = `import type { i32 } from "@pocketjs/framework/solid/std";\ninterface P { n: i32 }\n`;

describe("verdicts", () => {
  const sources = {
    equal: `export function case_a(): i32[] { const p: P = { n: 1 }; const q = p; q.n += 1; return [p.n, q.n]; }`,
    rejected: `export function case_a(): i32[] { const p: P = { n: 1 }; const ps = [p]; p.n += 1; return [p.n, ps[0]!.n]; }`,
    illTyped: `export function case_a(): i32 { return "a"; }`,
    trap: `export function case_a(): i32 { const ps: P[] = []; return ps[0]!.n; }`,
    script: `export function case_a(): i32 { return 1; }`,
    warned: `const size: number = 1;\nexport function case_a(): i32 { const p: P = { n: 1 }; const ps = [p]; p.n += 1; return ps[0]!.n; }`,
    long: `export function case_a(): i32 { let sum: i32 = 0; for (let i: i32 = 0; i < 4000; i++) { ${"sum = (sum * 31 + i) % 1000; ".repeat(40)} } return sum; }`,
    appended: `export function case_a(): i32 { let s = ""; for (let i: i32 = 0; i < 9000; i++) s += "ab"; return s.length; }`,
    nested: `function down(n: i32): i32 { return n === 0 ? 0 : down(n - 1) + 1; }\nexport function case_a(): i32 { return down(3000); }`,
    shallow: `function down(n: i32): i32 { return n === 0 ? 0 : down(n - 1) + 1; }\nexport function case_a(): i32 { return down(200); }`,
    absent: `export function case_a(): i32 { const ns: (i32 | null)[] = [null]; const n = ns[0]!; return 1; }`,
    noText: `export function case_a(): i32 { return 1; }\nexport function case_b(): () => i32 { return () => 1; }`,
  };
  const names = Object.keys(sources) as (keyof typeof sources)[];
  const jobs = names.map((name) => jobOfSource(PRELUDE + sources[name]));
  const batch = new Batch(jobs.map(({ source }) => source));
  const verdictOf = (name: keyof typeof sources): Verdict => {
    const i = names.indexOf(name);
    const job = jobs[i];
    if (job === undefined) throw new Error(`no source ${name}`);
    return judge(batch, i, job, "built");
  };

  test("an accepted program with the values of JavaScript", () => expect(verdictOf("equal")).toEqual({ kind: "equal", trapped: false }));
  test("a rejected program has the code of its diagnostic", () => expect(causeOf(verdictOf("rejected"))).toBe("MT7030 `…` is written while `…` names the same object"));
  test("a file with a type error does not affect the others", () => expect(verdictOf("illTyped").kind).toBe("ill-typed"));
  test("both runs trap", () => expect(verdictOf("trap")).toEqual({ kind: "equal", trapped: true }));
  test("a rejection has the first error, and not a warning before it", () => expect(verdictOf("warned")).toMatchObject({ kind: "rejected", code: "MT7030" }));
  test("a long run with an end has one in the interpreter", () => {
    expect(verdictOf("long")).toEqual({ kind: "equal", trapped: false });
    expect(verdictOf("appended")).toEqual({ kind: "equal", trapped: false });
  });
  test("nested calls that only JavaScript has the depth for are not compared", () => {
    expect(verdictOf("nested")).toEqual({ kind: "excluded", reason: "deep recursion" });
    expect(verdictOf("shallow")).toEqual({ kind: "equal", trapped: false });
  });
  test("`x!` of null traps in both runs", () => expect(verdictOf("absent")).toEqual({ kind: "equal", trapped: true }));
  test("a result without a text excludes the program", () => expect(verdictOf("noText")).toEqual({ kind: "excluded", reason: "no text" }));
});

describe("the guest", () => {
  const run = (body: string): GuestOutcome => runGuest({ guest: `function case_a() { ${body} }`, cases: ["case_a"] });

  test("traps where native code does", () => {
    expect(run("$some([][0]);")).toMatchObject({ kind: "observed", lines: ["trap case_a"], isTrap: true });
    expect(run("$some(null);")).toMatchObject({ isTrap: true });
    expect(run("$at([1], 2).v = 1;")).toMatchObject({ isTrap: true });
    expect(run("$at([1], -1).v = 1;")).toMatchObject({ isTrap: true });
    expect(run("$at({}, 'n', true).v++;")).toMatchObject({ isTrap: true });
    expect(run("const xs = [1]; $at(xs, 1).v = 2; return xs;")).toMatchObject({ lines: ["result case_a [1,2]"] });
  });

  test("leaves out programs outside of the language", () => {
    expect(run("return $made([1, , 2]);")).toMatchObject({ kind: "excluded", reason: "hole" });
    expect(run("while (true) $tick(1);")).toMatchObject({ kind: "excluded", reason: "no end" });
    expect(run("const p = { q: null }; p.q = p; return p;")).toMatchObject({ kind: "excluded", reason: "cycle" });
    expect(run("return () => 1;")).toMatchObject({ kind: "excluded", reason: "no text" });
  });

  test("a run that takes all memory or the whole stack has no end", () => {
    const grown = ["let xs = [1]; for (;;) xs = $made(xs.concat(xs));", 'let s = "a"; for (;;) $made(s += s);', 'let s = "a"; for (;;) s += s;', "const f = () => 1 + f(); return f();"];
    for (const body of grown) expect(run(body)).toMatchObject({ kind: "excluded", reason: "no end" });
    // An error of the program with the same class is a trap.
    expect(run('return "a".repeat(-1);')).toMatchObject({ lines: ["trap case_a"] });
  });

  test("a run with an end that is worth a comparison keeps it", () => {
    expect(run("let n = 0; for (let i = 0; i < 200_000; i++) { $tick(10); n++; } return n;")).toMatchObject({ kind: "observed", lines: ["result case_a 200000"], ticks: 2_000_000 });
    // The text before is no part of what is appended.
    expect(run('let s = ""; for (let i = 0; i < 20_000; i++) { $tick(5); s += $made("ab"); } return s.length;')).toMatchObject({ kind: "observed", ticks: 140_000 });
  });

  test("counts the calls that are active", () => {
    const guest = "const f = (n) => ($enter(1), $leave(n > 0 ? f(n - 1) : 0)); function case_a() { f(1); f(4); return f(2); }";
    expect(runGuest({ guest, cases: ["case_a"] })).toMatchObject({ kind: "observed", depth: 5, ticks: 10 });
  });

  test("calls nothing behind the function that traps", () => {
    const guest = "function case_a() { return 1; } function case_b() { $some(undefined); } function case_c() { for (;;) $tick(1); }";
    expect(runGuest({ guest, cases: ["case_a", "case_b", "case_c"] })).toMatchObject({ kind: "observed", lines: ["result case_a 1", "trap case_b"], cases: ["case_a", "case_b"] });
    expect(runGuest({ guest: `$some(undefined); ${guest}`, cases: ["case_a"] })).toMatchObject({ lines: ["trap init"], cases: [] });
  });

  test("keeps the logs before a trap", () => {
    expect(run(`console.log("a", 1); $some(undefined);`)).toMatchObject({ lines: ['log case_a "a 1"', "trap case_a"] });
  });
});

test("the class of a difference", () => {
  expect(compareLines(["result a 1"], ["result a 2"], null, "built")).toMatchObject({ class: "different", stage: "built" });
  expect(compareLines(["result a 1", "trap b"], ["result a 1", "result b 2"], null, "owned")).toMatchObject({ class: "trap", cause: "the compiled program does not trap" });
  expect(compareLines(["result a 1", "result b 2"], ["result a 1", "trap b"], "no-variant: a text", "owned")).toMatchObject({ class: "trap", cause: "the compiled program traps, no-variant" });
  expect(compareLines(["result a 1", "result b 2"], ["result a 1"], null, "built")).toMatchObject({ class: "different" });
  expect(compareLines(["result a 1"], ["result a 1", "result b 2"], null, "built")).toMatchObject({ class: "different" });
  expect(compareLines(["result a 1", "trap b"], ["result a 1", "trap b"], null, "built")).toEqual({ kind: "equal", trapped: true });
});

test("programs that differ in names and numbers have one shape", () => {
  expect(shapeOf("const p12 = q3[0]; p12.n = 7;")).toBe(shapeOf("const p4 = q9[1]; p4.n = 2;"));
  expect(shapeOf("p1.n = p1.m;")).not.toBe(shapeOf("p1.n = p2.m;"));
});

test("the compiler is wrong in one place for programs with other names", () => {
  const crash = (message: string): Verdict => {
    const error = new Error(message);
    error.stack = `Error: ${message}\n    at bug (/r/microts/compiler/support/assert.ts:1:1)\n    at fail (/r/microts/compiler/mir/verify.ts:20:3)\n    at checkPlace (/r/microts/compiler/mir/verify.ts:90:7)`;
    return { kind: "defect", class: "crash", stage: "owned", ...describeError(error) };
  };
  const key = causeKey(crash("[dominance] in case_a: counter is read before it has a value\n[no-clone] in f"));
  expect(key).toBe("crash at owned: [dominance] at checkPlace (microts/compiler/mir/verify.ts:90:7)");
  expect(causeKey(crash("[dominance] in Point.move: total is read before it has a value"))).toBe(key);
  expect(causeKey(crash("[phase] in case_a: counter"))).not.toBe(key);
  // The text that is printed has the names.
  expect(causeOf(crash("in case_a: counter"))).toContain("counter");
});

describe("the shrinker", () => {
  /** Rejects every program whose text has the pattern. */
  const judgeOf = (word: RegExp) => ({
    asked: 0,
    async *run(jobs: readonly Job[]): AsyncGenerator<Verdict> {
      for (const { source } of jobs) {
        this.asked++;
        yield word.test(source) ? { kind: "rejected", code: "MT7030", message: "", rendered: "" } : { kind: "equal", trapped: false };
      }
    },
  });

  test("keeps what the verdict needs and nothing else", async () => {
    const words = [".reverse()", ".splice(", " of "];
    for (const word of words) {
      const program = Array.from({ length: 200 }, (_, seed) => randomProgram(seed)).find((one) => printProgram(one).includes(word));
      if (program === undefined) throw new Error(`no program has ${word}`);
      const small = await shrink(program, judgeOf(new RegExp(RegExp.escape(word))), (verdict) => verdict.kind === "rejected", { budgetMs: 20_000 });
      const source = printProgram(small);
      expect(source).toContain(word);
      expect(source.trim().split("\n").length).toBeLessThan(6);
      // A case function that is removed is not called.
      expect(jobOf(small).cases).toEqual(program.cases.filter((name) => source.includes(`function ${name}(`)));
    }
  }, 60_000);

  test("makes an expression smaller where its statement stays", async () => {
    const wanted = /return [^;\n]*\.length/;
    const program = Array.from({ length: 400 }, (_, seed) => randomProgram(seed)).find((one) => /return [^;\n]* \? [^;\n]*\.length/.test(printProgram(one)));
    if (program === undefined) throw new Error("no program has the expression");
    const small = printProgram(await shrink(program, judgeOf(wanted), (verdict) => verdict.kind === "rejected", { budgetMs: 20_000 }));
    expect(small).toMatch(wanted);
    expect(small).not.toContain(" ? ");
  }, 60_000);
});
