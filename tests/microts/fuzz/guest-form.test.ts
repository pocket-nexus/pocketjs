// The script the guest runs for the text of a program.

import { describe, expect, test } from "bun:test";
import { guestFormOf } from "../../../microts/compiler/testing/fuzz/guest-form.ts";
import { type GuestOutcome, runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";

const formOf = (source: string): string => guestFormOf(source).script;
const run = (body: string, before = ""): GuestOutcome => runGuest(jobOfSource(`${before}\nexport function case_a(): unknown { ${body} }`));
const linesOf = (body: string, before?: string): readonly string[] | string => {
  const outcome = run(body, before);
  return outcome.kind === "observed" ? outcome.lines : outcome.reason;
};

describe("the form of a program", () => {
  test("has no module syntax, and lists the case functions in order", () => {
    const { script, cases } = guestFormOf(`import type { i32 } from "std";\nexport const x: i32 = 1;\nexport function case_b() {}\nfunction case_c() {}\nexport function case_a() {}\nexport function other() {}`);
    expect(cases).toEqual(["case_b", "case_a"]);
    expect(script).not.toContain("import");
    expect(script).not.toContain("export");
  });

  for (const [source, form] of [
    // Each body counts its runs.
    ["for (const x of xs) f(x);", "for (const x of xs) { $tick(); f(x); }"],
    ["while (a) { b(); }", "while (a) { $tick(); b(); }"],
    ["do b(); while (a);", "do { $tick(); b(); } while (a);"],
    ["const f = (n: number): number => f(n);", "const f = (n: number): number => ($tick(), f(n));"],
    ["class C { get m() { return 1; } constructor() { this.n = 1; } }", "class C { get m() { $tick(); return 1; } constructor() { $tick(); this.n = 1; } }"],
    // An asserted value is tested, except in a place that is assigned, in a chain and in the call of a method.
    ["a.b!.c!.d = e!;", "$some($some(a.b).c).d = $some(e);"],
    ["xs[0]!++;", "xs[0]++;"],
    ["[a!, b.c!] = d;", "[a, b.c] = d;"],
    ["a?.b!.c;", "a?.b.c;"],
    ["a.f!(1); g!(1);", "a.f(1); $some(g)(1);"],
    ["xs[i] = y = ys[0]!;", "$set(xs, i, y = $some(ys[0]));"],
    ["a.b[i]![j]! = 1;", "$set($some(a.b[i]), j, 1);"],
    // What an expression makes is counted once.
    ["a + b + (c + d);", "$made(a + b + (c + d));"],
    ["s += t;", "$made(s += t);"],
    ["`a${b}`; tag`a${b}`;", "$made(`a${b}`); tag`a${b}`;"],
    ["xs.concat(ys).length;", "$made(xs.concat(ys)).length;"],
    ["xs?.slice(1).length;", "xs?.slice(1).length;"],
    ["xs?.slice(1);", "$made(xs?.slice(1));"],
    ["[...a, b]; [a, b]; f(...a);", "$made([...a, b]); [a, b]; f(...$made(a));"],
    ["xs.push(1); xs.a.splice(1, 2);", "$passed(xs).push(1); $made($passed(xs.a).splice(1, 2));"],
    ["enum E { A = 1 + 2 } type T = `a${string}`;", "enum E { A = 1 + 2 } type T = `a${string}`;"],
  ] as const) {
    test(source, () => expect(formOf(source)).toBe(form));
  }
});

describe("the form keeps the values of JavaScript", () => {
  test("results of the rewritten expressions", () => {
    expect(linesOf("const xs = [1, 2]; const y = (xs[2] = 3); xs[0]!++; return [y, xs, xs.slice(1), `${xs.length}` + 1];")).toEqual(['result case_a [3,[2,2,3],[2,3],"31"]']);
    expect(linesOf("const o: { a?: { b: number[] } } = {}; return [o.a?.b.slice(1).length, o.a?.b!.length];")).toEqual(["result case_a [undefined,undefined]"]);
    expect(linesOf("return [new C().m!(), new C().n];", "class C { n = 2; m?() { return this.n; } }")).toEqual(["result case_a [2,2]"]);
  });

  test("and traps where native code does", () => {
    expect(linesOf("const xs: number[] = []; return xs[0]!;")).toEqual(["trap case_a"]);
    expect(linesOf("const xs = [1]; xs[2] = 1; return xs;")).toEqual(["trap case_a"]);
  });

  test("a handwritten program without an end is excluded", () => {
    for (const body of ["for (;;);", "const f = (): number => f(); return f();", "let xs = [1]; for (const x of xs) xs.push(x);", "let xs = [1]; for (;;) xs = xs.concat(xs);", 'let s = "ab"; while (true) s = s.replaceAll("a", s);']) {
      expect(linesOf(body)).toBe("no end");
    }
  });
});
