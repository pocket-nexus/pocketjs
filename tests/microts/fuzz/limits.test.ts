// The limits of a run in the interpreter follow from what the guest counted: a program with
// an end has one in both runs, and one without an end takes a bounded time.

import { describe, expect, test } from "bun:test";
import { countPure, StepBudget } from "../../../microts/compiler/mir/interp-steps.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { type Job, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";

const program = (body: string, before = ""): Job =>
  jobOfSource(`import { fill, type i32 } from "@pocketjs/framework/solid/std";\n${before}\nexport function case_a(): i32 { ${body} }`);

/** Programs whose runs are long in different ways. */
const LONG = {
  // No body runs, and the table has an element for each step.
  "a table of the module": program("return table[24_999]!;", `const table: i32[] = [${Array.from({ length: 25_000 }, (_, i) => i % 10).join(", ")}];`),
  // The compiler makes these by one `push` for each element.
  "arrays of many elements": program("const xs: i32[] = fill(3000, 1); return [...xs, ...xs.map((x) => x + 1).filter((x) => x > 0)].length;"),
  "a large array of the library": program("return fill(14_000, 1).map((x) => x + 1).length;"),
  "a sort with a comparator": program("const xs: i32[] = []; for (let i: i32 = 0; i < 3000; i++) xs.push((i * 31) % 1009); xs.sort((a, b) => a - b); return xs[3]!;"),
  "a search in each turn of a loop": program("const xs: i32[] = fill(90, 1); let n: i32 = 0; for (let i: i32 = 0; i < 2000; i++) if (xs.some((x) => x === i)) n++; return n;"),
  "text that grows": program('let s = ""; for (let i: i32 = 0; i < 20_000; i++) s += "ab"; return s.length;'),
  "calls in calls": program("return fib(20);", "function fib(n: i32): i32 { return n < 2 ? n : fib(n - 1) + fib(n - 2); }"),
};

describe("a program with an end has one in the interpreter", () => {
  const jobs = Object.values(LONG);
  const batch = new Batch(jobs.map(({ source }) => source));
  for (const [i, name] of Object.keys(LONG).entries()) {
    test(name, () => {
      const job = jobs[i];
      if (job === undefined) throw new Error(`no program ${name}`);
      expect(judge(batch, i, job, "owned")).toEqual({ kind: "equal", trapped: false } satisfies Verdict);
    });
  }
});

test("an array that does not fit in the budget is not made", () => {
  const make = (): never => {
    throw new Error("the array is made");
  };
  expect(() => countPure("seq.filled", [5000, 0], new StepBudget(1000), make)).toThrow("more than 1000 steps");
});
