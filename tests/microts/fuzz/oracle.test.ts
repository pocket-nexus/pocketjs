// The judgement of one program, and the shrinker with a judge that reads the text.

import { describe, expect, test } from "bun:test";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { type GuestOutcome, runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { type Job, jobOf, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { compareLines, judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { causeOf, shapeOf } from "../../../microts/compiler/testing/fuzz/report.ts";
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
});

describe("the guest", () => {
  const run = (body: string): GuestOutcome => runGuest({ source: "", guest: `function case_a() { ${body} }`, cases: ["case_a"] });

  test("traps where native code does", () => {
    expect(run("$some([][0]);")).toMatchObject({ kind: "observed", lines: ["trap case_a"], isTrap: true });
    expect(run("$set([1], 2, 1);")).toMatchObject({ isTrap: true });
    expect(run("const xs = [1]; $set(xs, 1, 2); return xs;")).toMatchObject({ lines: ["result case_a [1,2]"] });
  });

  test("leaves out programs outside of the language", () => {
    expect(run("return $dense([1, , 2]);")).toEqual({ kind: "excluded", reason: "hole" });
    expect(run("while (true) $tick();")).toEqual({ kind: "excluded", reason: "no end" });
    expect(run("const p = { q: null }; p.q = p; return p;")).toEqual({ kind: "excluded", reason: "cycle" });
  });

  test("keeps the logs before a trap", () => {
    expect(run(`console.log("a", 1); $some(undefined);`)).toMatchObject({ lines: ['log case_a "a 1"', "trap case_a"] });
  });
});

test("the class of a difference", () => {
  expect(compareLines(["result a 1"], ["result a 2"], null, "built")).toMatchObject({ class: "different", stage: "built" });
  expect(compareLines(["result a 1", "trap b"], ["result a 1", "result b 2"], null, "owned")).toMatchObject({ class: "trap" });
  expect(compareLines(["result a 1"], ["result a 1", "result b 2"], null, "built")).toMatchObject({ class: "different" });
  expect(compareLines(["result a 1", "trap b"], ["result a 1", "trap b"], null, "built")).toEqual({ kind: "equal", trapped: true });
});

test("programs that differ in names and numbers have one shape", () => {
  expect(shapeOf("const p12 = q3[0]; p12.n = 7;")).toBe(shapeOf("const p4 = q9[1]; p4.n = 2;"));
  expect(shapeOf("p1.n = p1.m;")).not.toBe(shapeOf("p1.n = p2.m;"));
});

describe("the shrinker", () => {
  /** Rejects every program whose text has the word. */
  const judgeOf = (word: string) => ({
    asked: 0,
    async *run(jobs: readonly Job[]): AsyncGenerator<Verdict> {
      for (const { source } of jobs) {
        this.asked++;
        yield source.includes(word) ? { kind: "rejected", code: "MT7030", message: word, rendered: "" } : { kind: "equal", trapped: false };
      }
    },
  });

  test("keeps what the verdict needs and nothing else", async () => {
    const words = [".reverse()", ".splice(", " of "];
    for (const word of words) {
      const program = Array.from({ length: 200 }, (_, seed) => randomProgram(seed)).find((one) => printProgram(one, "source").includes(word));
      if (program === undefined) throw new Error(`no program has ${word}`);
      const small = await shrink(program, judgeOf(word), (verdict) => verdict.kind === "rejected", { budgetMs: 20_000 });
      const source = printProgram(small, "source");
      expect(source).toContain(word);
      expect(source.trim().split("\n").length).toBeLessThan(6);
      // A case function that is removed is not called.
      expect(jobOf(small).cases).toEqual(program.cases.filter((name) => source.includes(`function ${name}(`)));
    }
  }, 60_000);
});
